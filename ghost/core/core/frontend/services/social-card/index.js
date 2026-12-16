const sharp = require('sharp');
const logging = require('@tryghost/logging');
const config = require('../../../shared/config');
const settingsCache = require('../../../shared/settings-cache');
const urlUtils = require('../../../shared/url-utils').default;
const { api } = require('../proxy');

const WIDTH = 1200;
const HEIGHT = 630;
const PADDING = 80;
const ROUTE = /^\/social\/([a-z0-9-]+)\.png$/;

// Rendered PNGs keyed by slug; an entry is reused while the post's updated_at matches
const cache = new Map();

function getSocialCardUrl(post) {
  return urlUtils.urlFor({ relativeUrl: `/social/${post.slug}.png` }, true);
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Greedy word wrap using an average glyph width, since SVG has no text layout
function wrapText(text, fontSize, maxWidth, maxLines) {
  const maxChars = Math.floor(maxWidth / (fontSize * 0.56));
  const lines = [];
  let line = '';

  for (const word of text.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxChars || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) {
    lines.push(line);
  }

  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\W*\s*\S*$/, '')}…`;
  }
  return lines;
}

// Shrink the title until it fits in four lines
function layoutTitle(title) {
  for (const fontSize of [76, 66, 58]) {
    const lines = wrapText(title, fontSize, WIDTH - PADDING * 2, 4);
    if (!lines[lines.length - 1].endsWith('…') || fontSize === 58) {
      return { fontSize, lines };
    }
  }
}

function buildSvg(post) {
  const accent = settingsCache.get('accent_color') || '#15171a';
  const siteTitle = settingsCache.get('title') || '';
  const author = post.primary_author?.name;
  const footer = [author, siteTitle].filter(Boolean).join(' · ');

  const { fontSize, lines } = layoutTitle(post.title);
  const lineHeight = Math.round(fontSize * 1.15);
  const titleTop = PADDING + 40 + fontSize;

  const titleSpans = lines
    .map(
      (line, i) =>
        `<tspan x="${PADDING}" y="${titleTop + i * lineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
  <rect width="100%" height="100%" fill="#fbfaf8"/>
  <rect x="${PADDING}" y="${PADDING}" width="96" height="10" fill="${escapeXml(accent)}"/>
  <text font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="700" fill="#15171a">${titleSpans}</text>
  <text x="${PADDING}" y="${HEIGHT - PADDING}" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#5c6166">${escapeXml(footer)}</text>
</svg>`;
}

async function renderSocialCard(slug) {
  const response = await api.postsPublic.read({ slug, include: 'authors' });
  const post = response?.posts?.[0];
  if (!post) {
    return null;
  }

  const cached = cache.get(slug);
  if (cached && cached.updatedAt === post.updated_at) {
    return cached.png;
  }

  const png = await sharp(Buffer.from(buildSvg(post))).png().toBuffer();
  cache.set(slug, { updatedAt: post.updated_at, png });
  return png;
}

function mountSocialCardRoutes(siteApp) {
  siteApp.get(ROUTE, async (req, res, next) => {
    try {
      const png = await renderSocialCard(req.params[0]);
      if (!png) {
        return next();
      }

      res.set({
        'Content-Type': 'image/png',
        'Cache-Control': `public, max-age=${config.get('caching:socialCard:maxAge')}`,
      });
      return res.send(png);
    } catch (err) {
      // Missing posts surface as NotFoundError from the API; fall through to the 404 handler
      if (err.statusCode === 404) {
        return next();
      }
      logging.error({ err, url: { path: req.path } }, `[social-card] ${err.message}`);
      return next(err);
    }
  });
}

module.exports = {
  getSocialCardUrl,
  mountSocialCardRoutes,
};
