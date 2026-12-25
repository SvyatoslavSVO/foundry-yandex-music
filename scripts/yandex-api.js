import { md5 } from "./md5.js";

export const YANDEX_API_BASE = "https://api.music.yandex.net";
export const YANDEX_SIGN_SALT = "XGRlBW9FXlekgbPrRHuSiA";
export const YANDEX_CLIENT_HEADER = "YandexMusicAndroid/24023621";

/**
 * Checks whether a proxy URL points to a local/loopback address unreachable by remote players.
 * @param {string} [proxyUrl]
 * @returns {boolean}
 */
export function isLocalProxyUrl(proxyUrl = "") {
  const trimmed = (proxyUrl || "").trim();
  if (!trimmed) return false;
  try {
    const { hostname } = new URL(trimmed);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      hostname === "0.0.0.0" ||
      hostname.endsWith(".local")
    );
  } catch {
    return false;
  }
}

/**
 * Wraps a target URL through the configured CORS proxy if proxyUrl is provided.
 * @param {string} targetUrl
 * @param {string} [proxyUrl]
 * @returns {string}
 */
export function buildProxiedUrl(targetUrl, proxyUrl = "") {
  const trimmed = (proxyUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return targetUrl;
  return `${trimmed}/?url=${encodeURIComponent(targetUrl)}`;
}

/**
 * Converts a Yandex Music coverUri template into an HTTPS image URL.
 * @param {string} [coverUri]
 * @param {string} [size="200x200"]
 * @returns {string}
 */
export function buildCoverUrl(coverUri, size = "200x200") {
  if (!coverUri) return "";
  const normalized = coverUri.replace("%%", size).replace(/^https?:\/\//, "");
  return `https://${normalized}`;
}

/**
 * Generates the MD5 signature required for Yandex Music direct mp3 downloads.
 * @param {string} path - Path from download-info XML (e.g. "/get-mp3/.../track.mp3")
 * @param {string} s - Salt/token "s" from download-info XML
 * @returns {string}
 */
export function generateTrackSign(path, s) {
  if (!path || !s) {
    throw new Error("Both 'path' and 's' are required to generate track sign.");
  }
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return md5(`${YANDEX_SIGN_SALT}${cleanPath}${s}`);
}

/**
 * Parses the XML returned by downloadInfoUrl into { host, path, ts, s }.
 * Works in both browser (DOMParser) and Node.js (regex fallback).
 * @param {string} xmlText
 * @returns {{ host: string, path: string, ts: string, s: string }}
 */
export function parseDownloadInfoXml(xmlText) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    throw new Error("Empty download-info XML response.");
  }

  const readTag = (tag) => {
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(xmlText, "application/xml");
      const node = doc.querySelector(tag);
      if (node?.textContent) return node.textContent.trim();
    }
    const match = xmlText.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, "i"));
    return match ? match[1].trim() : "";
  };

  const host = readTag("host");
  const path = readTag("path");
  const ts = readTag("ts");
  const s = readTag("s");

  if (!host || !path || !ts || !s) {
    throw new Error("Incomplete download-info XML: missing host, path, ts, or s.");
  }

  return { host, path, ts, s };
}

/**
 * Builds the direct mp3 stream URL from parsed download-info XML parameters.
 * @param {{ host: string, path: string, ts: string, s: string }} info
 * @returns {string}
 */
export function buildDirectTrackUrl({ host, path, ts, s }) {
  const sign = generateTrackSign(path, s);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `https://${host}/get-mp3/${sign}/${ts}${normalizedPath}`;
}

/**
 * Selects the best MP3 stream entry from /tracks/{id}/download-info result.
 * @param {Array<{ codec?: string, bitrateInKbps?: number, downloadInfoUrl?: string, preview?: boolean }>} entries
 * @returns {object}
 */
export function selectBestDownloadInfo(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("No download info entries available for this track.");
  }

  const mp3Entries = entries.filter((item) => item?.codec === "mp3" && item?.downloadInfoUrl);
  const candidates = mp3Entries.length > 0 ? mp3Entries : entries.filter((item) => item?.downloadInfoUrl);
  if (candidates.length === 0) {
    throw new Error("No valid stream URLs found in download info.");
  }

  const fullTracks = candidates.filter((item) => !item.preview);
  const pool = fullTracks.length > 0 ? fullTracks : candidates;

  return [...pool].sort((a, b) => (b.bitrateInKbps || 0) - (a.bitrateInKbps || 0))[0];
}

/**
 * Normalizes a raw Yandex track object into a compact, token-free structure.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeTrack(raw) {
  const artists = Array.isArray(raw?.artists)
    ? raw.artists.map((a) => a.name).filter(Boolean).join(", ")
    : "";
  const coverUri = raw?.coverUri || raw?.ogImage || raw?.albums?.[0]?.coverUri || "";
  return {
    id: String(raw?.id ?? ""),
    title: raw?.title || "Unknown Track",
    artists: artists || "Unknown Artist",
    album: raw?.albums?.[0]?.title || "",
    durationMs: Number(raw?.durationMs) || 0,
    coverUrl: buildCoverUrl(coverUri, "200x200"),
    available: raw?.available !== false
  };
}

/**
 * Client service for Yandex Music unofficial API.
 * Must only be instantiated with a token on the GM client.
 */
export class YandexMusicAPI {
  /**
   * @param {object} options
   * @param {string} options.token - Yandex Music OAuth token
   * @param {string} [options.proxyUrl=""] - Optional CORS proxy base URL
   * @param {typeof fetch} [options.fetchImpl=globalThis.fetch] - Custom fetch for testing
   */
  constructor({ token = "", proxyUrl = "", fetchImpl = globalThis.fetch.bind(globalThis) } = {}) {
    this.token = token.trim();
    this.proxyUrl = proxyUrl.trim();
    this.fetchImpl = fetchImpl;
    this._cachedUid = null;
  }

  setConfig({ token, proxyUrl }) {
    if (typeof token === "string" && token.trim() !== this.token) {
      this.token = token.trim();
      this._cachedUid = null;
    }
    if (typeof proxyUrl === "string") {
      this.proxyUrl = proxyUrl.trim();
    }
  }

  hasToken() {
    return Boolean(this.token);
  }

  /**
   * Performs an authenticated request to Yandex Music API.
   * @param {string} endpoint
   * @param {RequestInit} [options]
   * @returns {Promise<any>}
   */
  async request(endpoint, options = {}) {
    if (!this.token) {
      throw new Error("Yandex Music OAuth token is not configured.");
    }

    const targetUrl = endpoint.startsWith("http")
      ? endpoint
      : `${YANDEX_API_BASE}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const url = buildProxiedUrl(targetUrl, this.proxyUrl);

    const headers = {
      Accept: "application/json",
      Authorization: `OAuth ${this.token}`,
      "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER,
      ...(options.headers || {})
    };

    let response;
    try {
      response = await this.fetchImpl(url, { ...options, headers });
    } catch (err) {
      const hint = this.proxyUrl
        ? `Check that your CORS proxy (${this.proxyUrl}) is reachable.`
        : "Browser blocked the request (likely CORS). Configure a CORS proxy URL in module settings.";
      throw new Error(`Network error contacting Yandex Music: ${err.message}. ${hint}`);
    }

    if (!response.ok) {
      let details = "";
      try {
        const body = await response.json();
        details = body?.error?.message || body?.invocationInfo?.["req-id"] || "";
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(`Yandex Music API error (${response.status})${details ? `: ${details}` : ""}`);
    }

    const contentType = response.headers?.get?.("content-type") || "";
    if (contentType.includes("xml") || contentType.includes("text/plain")) {
      return response.text();
    }
    return response.json();
  }

  /**
   * Validates the OAuth token and returns account info.
   * @returns {Promise<{ uid: number, login: string, displayName: string, plus: boolean }>}
   */
  async validateToken() {
    const data = await this.request("/account/status");
    const account = data?.result?.account;
    if (!account?.uid) {
      throw new Error("Invalid OAuth token or empty account status.");
    }
    this._cachedUid = account.uid;
    return {
      uid: account.uid,
      login: account.login || "",
      displayName: account.displayName || account.fullName || account.login || String(account.uid),
      plus: Boolean(data?.result?.plus?.hasPlus)
    };
  }

  async getUid() {
    if (this._cachedUid) return this._cachedUid;
    const status = await this.validateToken();
    return status.uid;
  }

  /**
   * Searches tracks, albums, and playlists.
   * @param {string} query
   * @param {"all"|"track"|"album"|"playlist"} [type="all"]
   * @param {number} [page=0]
   */
  async search(query, type = "all", page = 0) {
    const trimmed = (query || "").trim();
    if (!trimmed) {
      return { tracks: [], albums: [], playlists: [] };
    }

    const params = new URLSearchParams({
      text: trimmed,
      type,
      page: String(page),
      nocorrect: "false"
    });
    const data = await this.request(`/search?${params.toString()}`);
    const result = data?.result || {};

    const tracks = (result.tracks?.results || []).map(normalizeTrack);
    const albums = (result.albums?.results || []).map((album) => ({
      id: String(album.id),
      title: album.title || "Unknown Album",
      artists: (album.artists || []).map((a) => a.name).filter(Boolean).join(", "),
      trackCount: album.trackCount || 0,
      year: album.year || "",
      coverUrl: buildCoverUrl(album.coverUri || album.ogImage, "200x200")
    }));
    const playlists = (result.playlists?.results || []).map((pl) => ({
      uid: String(pl.owner?.uid ?? pl.uid ?? ""),
      kind: String(pl.kind ?? ""),
      title: pl.title || "Untitled Playlist",
      owner: pl.owner?.name || pl.owner?.login || "",
      trackCount: pl.trackCount || 0,
      coverUrl: buildCoverUrl(pl.cover?.uri || pl.ogImage, "200x200")
    }));

    return { tracks, albums, playlists };
  }

  /**
   * Returns all user-owned playlists.
   */
  async getUserPlaylists() {
    const uid = await this.getUid();
    const data = await this.request(`/users/${uid}/playlists/list`);
    const list = Array.isArray(data?.result) ? data.result : [];
    return list.map((pl) => ({
      uid: String(pl.uid ?? uid),
      kind: String(pl.kind),
      title: pl.title || "Untitled Playlist",
      trackCount: pl.trackCount || 0,
      coverUrl: buildCoverUrl(pl.cover?.uri || pl.ogImage, "200x200")
    }));
  }

  /**
   * Returns tracks of a specific playlist.
   * @param {string|number} uid
   * @param {string|number} kind
   */
  async getPlaylistTracks(uid, kind) {
    const data = await this.request(`/users/${uid}/playlists/${kind}`);
    const playlist = data?.result;
    const rawTracks = (playlist?.tracks || []).map((item) => item.track || item).filter(Boolean);
    return {
      title: playlist?.title || "Playlist",
      tracks: rawTracks.map(normalizeTrack)
    };
  }

  /**
   * Returns tracks of an album.
   * @param {string|number} albumId
   */
  async getAlbumTracks(albumId) {
    const data = await this.request(`/albums/${albumId}/with-tracks`);
    const album = data?.result;
    const volumes = Array.isArray(album?.volumes) ? album.volumes : [];
    const rawTracks = volumes.flat().filter(Boolean);
    return {
      title: album?.title || "Album",
      tracks: rawTracks.map(normalizeTrack)
    };
  }

  /**
   * Returns the user's "Liked" tracks ("Мне нравится").
   * @param {number} [limit=100]
   */
  async getLikedTracks(limit = 100) {
    const uid = await this.getUid();
    const data = await this.request(`/users/${uid}/likes/tracks`);
    const refs = data?.result?.library?.tracks || [];
    const ids = refs
      .slice(0, limit)
      .map((t) => (t.albumId ? `${t.id}:${t.albumId}` : String(t.id)))
      .filter(Boolean);

    if (ids.length === 0) return [];
    return this.getTracksByIds(ids);
  }

  /**
   * Fetches full track metadata in batches.
   * @param {string[]} trackIds
   */
  async getTracksByIds(trackIds) {
    const tracks = [];
    const chunkSize = 100;
    for (let i = 0; i < trackIds.length; i += chunkSize) {
      const chunk = trackIds.slice(i, i + chunkSize);
      const body = new URLSearchParams({ "track-ids": chunk.join(",") }).toString();
      const data = await this.request("/tracks", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body
      });
      const items = Array.isArray(data?.result) ? data.result : [];
      tracks.push(...items.map(normalizeTrack));
    }
    return tracks;
  }

  /**
   * Resolves a direct (or proxied) temporary MP3 stream URL for a track.
   * Safe to share with connected players because it contains no OAuth token.
   * By default, returns directUrl as streamUrl because HTML5 <audio> does not require CORS,
   * and never wraps audio streams in a localhost proxy URL that remote players cannot reach.
   * @param {string|number} trackId
   * @param {{ proxyAudio?: boolean }} [options]
   * @returns {Promise<{ directUrl: string, streamUrl: string, bitrateInKbps: number }>}
   */
  async getTrackStreamUrl(trackId, { proxyAudio = false } = {}) {
    const infoResponse = await this.request(`/tracks/${trackId}/download-info`);
    const best = selectBestDownloadInfo(infoResponse?.result || []);

    const xmlUrl = buildProxiedUrl(best.downloadInfoUrl, this.proxyUrl);
    const xmlResp = await this.fetchImpl(xmlUrl, {
      headers: {
        Authorization: `OAuth ${this.token}`,
        "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER
      }
    });

    if (!xmlResp.ok) {
      throw new Error(`Failed to fetch download-info XML (${xmlResp.status}).`);
    }

    const xmlText = await xmlResp.text();
    const parsed = parseDownloadInfoXml(xmlText);
    const directUrl = buildDirectTrackUrl(parsed);
    const useProxyForStream = Boolean(proxyAudio && this.proxyUrl && !isLocalProxyUrl(this.proxyUrl));
    const streamUrl = useProxyForStream ? buildProxiedUrl(directUrl, this.proxyUrl) : directUrl;

    return {
      directUrl,
      streamUrl,
      bitrateInKbps: best.bitrateInKbps || 192
    };
  }
}
