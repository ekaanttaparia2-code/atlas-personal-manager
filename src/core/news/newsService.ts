export interface NewsHeadline {
  title: string;
  summary: string;
  link: string;
  source: string;
  publishedAt: string;
  topic: string;
}

export interface WebSearchResult {
  title: string;
  snippet: string;
  url: string;
  source: string;
}

const FEED_BY_TOPIC: Record<string, { source: string; url: string }> = {
  technology: { source: 'TechCrunch', url: 'https://techcrunch.com/feed/' },
  ai: { source: 'Hacker News', url: 'https://hnrss.org/frontpage' },
  science: { source: 'ScienceDaily', url: 'https://www.sciencedaily.com/rss/top/science.xml' },
  world: { source: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  india: { source: 'BBC India', url: 'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml' }
};

function decodeXmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function summarizeSnippet(rawDesc: string, title: string): string {
  const clean = decodeXmlEntities(rawDesc)
    .replace(/Comments URL:.*$/i, '')
    .replace(/Article URL:.*$/i, '')
    .trim();
  if (!clean || clean.toLowerCase() === title.toLowerCase()) return '';
  if (clean.length <= 125) return clean;
  return `${clean.slice(0, 122).replace(/\s+\S*$/, '')}...`;
}

function parseRssItems(xml: string, source: string, topic: string, limit = 2): NewsHeadline[] {
  const results: NewsHeadline[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const itemXml of itemMatches.slice(0, limit)) {
    const titleMatch = itemXml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch = itemXml.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const descMatch = itemXml.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const dateMatch = itemXml.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
    const title = decodeXmlEntities(titleMatch?.[1] || '');
    const link = decodeXmlEntities(linkMatch?.[1] || '');
    if (title && /^https?:\/\//i.test(link)) {
      results.push({
        title,
        summary: summarizeSnippet(descMatch?.[1] || '', title),
        link,
        source,
        publishedAt: decodeXmlEntities(dateMatch?.[1] || '') || new Date().toISOString(),
        topic
      });
    }
  }
  return results;
}

export class DailyNewsService {
  private topics: string[];
  private cache: { fetchedAt: number; headlines: NewsHeadline[] } | null = null;
  private readonly cacheTtlMs = 15 * 60_000;
  private fetchFn: typeof fetch;

  constructor(topics: string[] = ['technology', 'ai', 'science', 'world'], fetchFn?: typeof fetch) {
    this.topics = topics.length > 0 ? topics : ['technology', 'world'];
    this.fetchFn = fetchFn || globalThis.fetch;
  }

  public getTopics(): string[] {
    return [...this.topics];
  }

  public setTopics(topics: string[]): void {
    const clean = topics.map(t => t.trim().toLowerCase()).filter(Boolean);
    this.topics = clean.length > 0 ? clean : ['technology', 'world'];
    this.cache = null;
  }

  public async getDailyHeadlines(forceRefresh = false): Promise<{
    headlines: NewsHeadline[];
    updatedAt: string;
    fromCache: boolean;
  }> {
    if (!forceRefresh && this.cache && (Date.now() - this.cache.fetchedAt) < this.cacheTtlMs) {
      return {
        headlines: this.cache.headlines,
        updatedAt: new Date(this.cache.fetchedAt).toISOString(),
        fromCache: true
      };
    }

    const activeTopics = this.topics.filter(t => FEED_BY_TOPIC[t]);
    const list = activeTopics.length > 0 ? activeTopics : ['world', 'technology'];

    const settled = await Promise.allSettled(
      list.slice(0, 4).map(async topic => {
        const cfg = FEED_BY_TOPIC[topic];
        const res = await this.fetchFn(cfg.url, {
          headers: { 'User-Agent': 'Atlas-Personal-Manager/2.0' },
          signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) return [] as NewsHeadline[];
        const xml = await res.text();
        return parseRssItems(xml, cfg.source, topic, 2);
      })
    );

    const combined: NewsHeadline[] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled') combined.push(...r.value);
    }

    if (combined.length > 0) {
      // Keep Daily Brief tight: 5 concise summarized headlines max
      this.cache = { fetchedAt: Date.now(), headlines: combined.slice(0, 5) };
      return {
        headlines: this.cache.headlines,
        updatedAt: new Date(this.cache.fetchedAt).toISOString(),
        fromCache: false
      };
    }

    return {
      headlines: this.cache?.headlines || [],
      updatedAt: new Date(this.cache?.fetchedAt || Date.now()).toISOString(),
      fromCache: Boolean(this.cache)
    };
  }

  /**
   * Live lightweight web lookup combining recent news RSS search and Wikipedia factual summaries.
   */
  public async searchWeb(query: string, limit = 6): Promise<{
    query: string;
    results: WebSearchResult[];
    searchedAt: string;
  }> {
    const cleanQuery = (query || '').trim();
    if (!cleanQuery) {
      return { query: '', results: [], searchedAt: new Date().toISOString() };
    }

    const newsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanQuery)}&hl=en-US&gl=US&ceid=US:en`;
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQuery)}&format=json&srlimit=3`;

    const [newsRes, wikiRes] = await Promise.allSettled([
      this.fetchFn(newsUrl, {
        headers: { 'User-Agent': 'Atlas-Personal-Manager/2.0' },
        signal: AbortSignal.timeout(7000)
      }),
      this.fetchFn(wikiUrl, {
        headers: { 'User-Agent': 'Atlas-Personal-Manager/2.0' },
        signal: AbortSignal.timeout(7000)
      })
    ]);

    const results: WebSearchResult[] = [];

    if (newsRes.status === 'fulfilled' && newsRes.value.ok) {
      try {
        const xml = await newsRes.value.text();
        const items = parseRssItems(xml, 'Live News', 'search', 4);
        for (const item of items) {
          results.push({
            title: item.title,
            snippet: item.summary || item.publishedAt,
            url: item.link,
            source: item.source
          });
        }
      } catch {}
    }

    if (wikiRes.status === 'fulfilled' && wikiRes.value.ok) {
      try {
        const json: any = await wikiRes.value.json();
        const hits = Array.isArray(json?.query?.search) ? json.query.search : [];
        for (const hit of hits.slice(0, 3)) {
          const title = decodeXmlEntities(hit.title || '');
          const snippet = decodeXmlEntities(hit.snippet || '');
          if (title) {
            results.push({
              title,
              snippet,
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
              source: 'Wikipedia'
            });
          }
        }
      } catch {}
    }

    return {
      query: cleanQuery,
      results: results.slice(0, Math.max(1, limit)),
      searchedAt: new Date().toISOString()
    };
  }
}
