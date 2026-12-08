import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '10mb' }));

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// Health check endpoint for Cloud Run startup/liveness probes
app.get('/healthz', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime() });
});

// Resolve real YouTube video title & channel via oEmbed for StudyTube pasted links
app.get('/api/youtube/oembed', async (req: Request, res: Response) => {
  const videoId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).json({ error: 'Invalid YouTube video ID.' });
  }

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const upstream = await fetch(oembedUrl, {
      signal: AbortSignal.timeout(3500),
      headers: { Accept: 'application/json' },
    });
    if (!upstream.ok) {
      return res.json({ title: null, author_name: null });
    }
    const data = (await upstream.json()) as { title?: string; author_name?: string };
    return res.json({
      title: typeof data.title === 'string' ? data.title.trim() : null,
      author_name: typeof data.author_name === 'string' ? data.author_name.trim() : null,
    });
  } catch {
    return res.json({ title: null, author_name: null });
  }
});

interface YouTubeProxySearchItem {
  youtubeId: string;
  title: string;
  channel: string;
  duration?: string;
  thumbnailUrl?: string;
  publishedAt?: string;
}

const YOUTUBE_SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
const YOUTUBE_SEARCH_CACHE_MAX = 120;
const youtubeSearchCache = new Map<
  string,
  { expiresAt: number; results: YouTubeProxySearchItem[] }
>();

function decodeServerHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function parseServerIsoDuration(iso?: string): string | undefined {
  if (!iso || typeof iso !== 'string') return undefined;
  if (iso === 'P0D') return 'Live';
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return undefined;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  if (h === 0 && m === 0 && s === 0) return 'Live';
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function getServerYouTubeApiKey(): string {
  const key = process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY || '';
  return typeof key === 'string' ? key.trim() : '';
}

// Server-side YouTube Data API v3 search proxy (keeps key off client & caches queries)
app.get('/api/youtube/search', async (req: Request, res: Response) => {
  const ytKey = getServerYouTubeApiKey();
  if (req.query.status === '1') {
    return res.json({ configured: Boolean(ytKey) });
  }

  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!rawQuery) {
    return res.status(400).json({ error: 'Missing search query.', results: [], configured: Boolean(ytKey) });
  }

  const cleanQuery = rawQuery.slice(0, 120);
  const scope =
    req.query.scope === 'spaces'
      ? 'spaces'
      : req.query.scope === 'music'
      ? 'music'
      : 'study';
  const rawMax = Number(req.query.maxResults);
  const maxResults = Number.isFinite(rawMax) ? Math.max(1, Math.min(12, Math.floor(rawMax))) : 8;

  if (!ytKey) {
    return res.json({
      configured: false,
      results: [],
      cached: false,
      message: 'YouTube Data API key is not configured on the server.',
    });
  }

  const effectiveQuery =
    scope === 'spaces' && !/\b(ambience|ambient|study|lofi|rain|cafe)\b/i.test(cleanQuery)
      ? `${cleanQuery} ambience study background`
      : cleanQuery;
  const cacheKey = `${scope}:${maxResults}:${effectiveQuery.toLowerCase()}`;
  const now = Date.now();
  const cached = youtubeSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return res.json({ configured: true, results: cached.results, cached: true });
  }

  try {
    const searchParams = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      videoEmbeddable: 'true',
      safeSearch: 'moderate',
      maxResults: String(maxResults),
      q: effectiveQuery,
      key: ytKey,
    });
    const searchUrl = `https://www.googleapis.com/youtube/v3/search?${searchParams.toString()}`;
    const searchRes = await fetch(searchUrl, {
      signal: AbortSignal.timeout(5500),
      headers: { Accept: 'application/json' },
    });

    if (!searchRes.ok) {
      const quotaLimited = searchRes.status === 403 || searchRes.status === 429;
      return res.json({
        configured: true,
        results: [],
        cached: false,
        error: quotaLimited
          ? 'YouTube search quota reached for now. Paste a direct link instead.'
          : 'YouTube search is temporarily unavailable.',
      });
    }

    const searchData = (await searchRes.json()) as { items?: any[] };
    const rawItems = Array.isArray(searchData?.items) ? searchData.items : [];
    const seenIds = new Set<string>();
    const baseResults: YouTubeProxySearchItem[] = [];

    for (const item of rawItems) {
      const id = item?.id?.videoId;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(id) || seenIds.has(id)) continue;
      seenIds.add(id);

      const rawThumb =
        item?.snippet?.thumbnails?.medium?.url ||
        item?.snippet?.thumbnails?.high?.url ||
        item?.snippet?.thumbnails?.default?.url;
      const safeThumb =
        typeof rawThumb === 'string' && rawThumb.startsWith('https://')
          ? rawThumb
          : `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

      baseResults.push({
        youtubeId: id,
        title: decodeServerHtmlEntities(String(item?.snippet?.title || `Video ${id}`)).slice(0, 140),
        channel: decodeServerHtmlEntities(String(item?.snippet?.channelTitle || 'YouTube')).slice(0, 80),
        thumbnailUrl: safeThumb,
        publishedAt: typeof item?.snippet?.publishedAt === 'string' ? item.snippet.publishedAt : undefined,
      });
    }

    // Best-effort 1-unit videos.list enrichment for real lecture durations
    if (baseResults.length > 0) {
      try {
        const detailParams = new URLSearchParams({
          part: 'contentDetails',
          id: baseResults.map(r => r.youtubeId).join(','),
          key: ytKey,
        });
        const detailRes = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?${detailParams.toString()}`,
          { signal: AbortSignal.timeout(3000), headers: { Accept: 'application/json' } }
        );
        if (detailRes.ok) {
          const detailData = (await detailRes.json()) as { items?: any[] };
          const durMap = new Map<string, string>();
          if (Array.isArray(detailData?.items)) {
            for (const v of detailData.items) {
              const id = typeof v?.id === 'string' ? v.id : '';
              const formatted = parseServerIsoDuration(v?.contentDetails?.duration);
              if (id && formatted) durMap.set(id, formatted);
            }
          }
          for (const item of baseResults) {
            const dur = durMap.get(item.youtubeId);
            if (dur) item.duration = dur;
          }
        }
      } catch {
        // Duration enrichment is optional
      }
    }

    if (youtubeSearchCache.size >= YOUTUBE_SEARCH_CACHE_MAX) {
      const oldestKey = youtubeSearchCache.keys().next().value;
      if (oldestKey) youtubeSearchCache.delete(oldestKey);
    }
    youtubeSearchCache.set(cacheKey, {
      expiresAt: now + YOUTUBE_SEARCH_CACHE_TTL_MS,
      results: baseResults,
    });

    return res.json({ configured: true, results: baseResults, cached: false });
  } catch {
    return res.json({
      configured: true,
      results: [],
      cached: false,
      error: 'Could not reach YouTube search right now. Try pasting a direct video link.',
    });
  }
});

// Gemini AI Study Bot assistant endpoint for PDF text highlights and study Q&A
app.post('/api/studybot/ask', async (req: Request, res: Response) => {
  const { textExcerpt, userQuery, documentName } = req.body || {};
  const cleanedExcerpt = typeof textExcerpt === 'string' ? textExcerpt.trim().slice(0, 4000) : '';
  const query =
    typeof userQuery === 'string' && userQuery.trim()
      ? userQuery.trim().slice(0, 500)
      : 'Explain this highlighted concept simply and give 2 key study takeaways.';

  if (!cleanedExcerpt) {
    return res.status(400).json({ error: 'Missing highlighted text excerpt.' });
  }

  if (ai) {
    try {
      const prompt = `You are Peakus Study Bot, an intelligent, sharp, and encouraging study tutor.
Document: ${documentName || 'Study Material'}
Highlighted Text Excerpt:
"${cleanedExcerpt}"

User Question: ${query}

Format your response cleanly with:
- Core Summary (1-2 clear sentences)
- Key Study Takeaways (2 concise bullet points)
- Quick Recall Question or Memory Hook`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
      });

      const text = response?.text || 'No response generated.';
      return res.json({ answer: text, source: 'gemini' });
    } catch (err: unknown) {
      console.warn('Gemini API Study Bot error:', err);
    }
  }

  // Graceful, educational fallback card when key is absent or in sandbox preview
  return res.json({
    answer: `### Core Concept Breakdown\n\n**Highlighted Passage:**\n> "${cleanedExcerpt.slice(0, 180)}${cleanedExcerpt.length > 180 ? '…' : ''}"\n\n**Key Takeaways:**\n- Focus on the main terminology and how it relates to your active task or lecture notes.\n- Try reciting the core concept in your own words before advancing to the next page.\n\n*Quick Recall:* How does this concept connect to the preceding section in ${documentName || 'this document'}?`,
    source: 'offline',
  });
});

async function startServer() {
  const distPath = path.resolve(__dirname, 'dist');
  const hasDist = fs.existsSync(path.resolve(distPath, 'index.html'));

  // Cloud Run sets K_SERVICE/K_REVISION for both dev sandbox and prod; check NODE_ENV and npm script first
  const isExplicitProd = process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start';
  const isExplicitDev =
    !isExplicitProd &&
    (process.env.NODE_ENV === 'development' ||
      process.env.npm_lifecycle_event === 'dev' ||
      process.argv.includes('--dev'));

  const isProd = isExplicitProd || (!isExplicitDev && hasDist);
  const port = Number(process.env.PORT) || 3000;

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        port,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    if (hasDist) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    } else {
      console.warn(`[Peakus Server] Production mode active but dist folder not found at ${distPath}.`);
      app.get('*', (_req: Request, res: Response) => {
        res.status(503).send('Peakus is initializing. Please ensure "npm run build" has completed.');
      });
    }
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Peakus Server listening on http://0.0.0.0:${port} [mode: ${isProd ? 'production' : 'development'}]`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, closing server...`);
    server.close(() => {
      console.log('Server terminated cleanly.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer();
