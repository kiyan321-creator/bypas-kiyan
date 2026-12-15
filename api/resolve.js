/**
 * BYPAS×KIYAN — Modular Shortlink Resolver Backend
 * Runtime: Vercel Serverless Function (Node.js)
 */

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 256 * 1024; // Batas baca 256 KB

// Sistem Domain Modular: mudah ditambah di masa depan
const DOMAIN_HANDLERS = {
  "move2link.co": resolveStandardRedirect,
  "sfl.gl": resolveStandardRedirect,
  "s.id": resolveStandardRedirect,
  "bit.ly": resolveStandardRedirect,
  "tinyurl.com": resolveStandardRedirect,
};

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({
      success: true,
      service: "BYPAS×KIYAN API",
      supportedDomains: Object.keys(DOMAIN_HANDLERS),
    });
  }

  if (requestIsNotPost(req)) {
    return res.status(405).json({
      success: false,
      error: "Metode tidak diizinkan. Gunakan POST.",
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ success: false, error: "Format JSON tidak valid." });
    }
  }

  const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
  if (!rawUrl) {
    return res.status(400).json({ success: false, error: "Parameter 'url' wajib diisi." });
  }

  const check = validatePublicUrl(rawUrl);
  if (!check.valid) {
    return res.status(400).json({ success: false, error: check.error });
  }

  const handlerKey = findHandlerKey(check.hostname);
  if (!handlerKey) {
    return res.status(403).json({
      success: false,
      error: `Domain "${check.hostname}" belum didukung.`,
    });
  }

  try {
    const domainHandler = DOMAIN_HANDLERS[handlerKey];
    const result = await domainHandler(check.url, check.hostname);

    if (!result.success) {
      return res.status(result.status || 422).json(result);
    }

    return res.status(200).json({
      success: true,
      source: check.url,
      destination: result.destination,
      hops: result.hops,
    });
  } catch {
    return res.status(504).json({
      success: false,
      error: "Waktu pemrosesan habis atau server tujuan gagal dihubungi.",
    });
  }
};

function requestIsNotPost(req) {
  return req.method !== "POST";
}

async function resolveStandardRedirect(startUrl, originalHost) {
  let currentUrl = startUrl;
  const hops = [];

  for (let i = 0; i < MAX_REDIRECTS; i++) {
    const urlCheck = validatePublicUrl(currentUrl);
    if (!urlCheck.valid) {
      return { success: false, error: "Redirect mengarah ke alamat yang tidak diizinkan.", status: 403 };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    // Jika server memberi HTTP Redirect (301, 302, 303, 307, 308)
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return { success: false, error: "Header redirect kosong dari server." };
      }

      const nextUrl = new URL(location, currentUrl).href;
      hops.push(nextUrl);

      const nextCheck = validatePublicUrl(nextUrl);
      if (!nextCheck.valid) {
        return { success: false, error: "Redirect mengarah ke alamat internal yang diblokir.", status: 403 };
      }

      if (!isSameOrSubdomain(nextCheck.hostname, originalHost)) {
        return { success: true, destination: nextCheck.url, hops };
      }

      currentUrl = nextCheck.url;
      continue;
    }

    // Jika diblokir proteksi bot / Cloudflare (403 / 429)
    if (response.status === 403 || response.status === 429) {
      const snippet = await readLimitedText(response, 8192);
      const isCfBlock =
        response.headers.get("cf-mitigated") === "challenge" ||
        hasHumanVerification(snippet) ||
        snippet.toLowerCase().includes("cloudflare");

      return {
        success: false,
        requiresHumanVerification: true,
        error: isCfBlock
          ? "Layanan ini dilindungi verifikasi bot/Cloudflare (403). Silakan buka link dan selesaikan verifikasi secara normal di browser."
          : "Server shortlink menolak pemeriksaan otomatis (403). Silakan buka link secara normal di browser.",
        status: 422,
      };
    }

    // Jika halaman merespons 200 OK tanpa HTTP redirect langsung
    if (response.ok) {
      const html = await readLimitedText(response, MAX_HTML_BYTES);

      if (hasHumanVerification(html)) {
        return {
          success: false,
          requiresHumanVerification: true,
          error:
            "Link ini memerlukan verifikasi manusia (CAPTCHA). Silakan buka link dan selesaikan verifikasi secara normal.",
          status: 422,
        };
      }

      const metaUrl = extractMetaRefresh(html, currentUrl);
      if (metaUrl) {
        const metaCheck = validatePublicUrl(metaUrl);
        if (metaCheck.valid && !isSameOrSubdomain(metaCheck.hostname, originalHost)) {
          hops.push(metaCheck.url);
          return { success: true, destination: metaCheck.url, hops };
        }
      }

      return {
        success: false,
        error:
          "URL tujuan belum ditemukan lewat HTTP redirect langsung. Halaman ini kemungkinan memakai timer atau verifikasi di browser.",
        status: 422,
      };
    }

    return {
      success: false,
      error: `Server shortlink merespons dengan status ${response.status}.`,
      status: 502,
    };
  }

  return {
    success: false,
    error: `Batas maksimal ${MAX_REDIRECTS} kali redirect tercapai sebelum tujuan ditemukan.`,
    status: 422,
  };
}

function validatePublicUrl(input) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { valid: false, error: "Format URL tidak valid." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Hanya protokol http atau https yang diizinkan." };
  }

  const hostname = parsed.hostname.replace(/^www\./, "").toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "[::1]" ||
    isPrivateIPv4(hostname)
  ) {
    return { valid: false, error: "Alamat internal atau localhost tidak diizinkan." };
  }

  return { valid: true, url: parsed.href, hostname };
}

function isPrivateIPv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;

  const [, a, b] = match.map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function findHandlerKey(hostname) {
  return Object.keys(DOMAIN_HANDLERS).find((domain) => isSameOrSubdomain(hostname, domain));
}

function isSameOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith("." + domain);
}

async function readLimitedText(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let received = 0;
  let text = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (received >= maxBytes) {
      await reader.cancel();
      break;
    }
  }
  return text;
}

function hasHumanVerification(html) {
  const lower = html.toLowerCase();
  return (
    lower.includes("cf-turnstile") ||
    lower.includes("g-recaptcha") ||
    lower.includes("h-captcha") ||
    lower.includes("just a moment...") ||
    lower.includes("checking your browser")
  );
}

function extractMetaRefresh(html, baseUrl) {
  const match = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'\s>]+)/i);
  if (!match || !match[1]) return null;
  try {
    return new URL(match[1], baseUrl).href;
  } catch {
    return null;
  }
}
