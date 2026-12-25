import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { md5 } from "../scripts/md5.js";
import {
  YANDEX_SIGN_SALT,
  isLocalProxyUrl,
  buildProxiedUrl,
  buildCoverUrl,
  generateTrackSign,
  parseDownloadInfoXml,
  buildDirectTrackUrl,
  selectBestDownloadInfo,
  YandexMusicAPI
} from "../scripts/yandex-api.js";
import { buildSocketPayload } from "../scripts/player.js";

test("md5 matches RFC 1321 test vectors and Node crypto", () => {
  assert.equal(md5(""), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(md5("a"), "0cc175b9c0f1b6a831c399e269772661");
  assert.equal(md5("abc"), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(md5("message digest"), "f96b697d7cb7938d525a2f31aaf161d0");

  const utf8Sample = "Яндекс Музыка + Foundry VTT 🎲";
  const expected = crypto.createHash("md5").update(utf8Sample, "utf8").digest("hex");
  assert.equal(md5(utf8Sample), expected);
});

test("generateTrackSign produces exact Yandex MD5 signature", () => {
  const path = "/get-mp3/ab12cd34/123456789/rmusic/U2FsdGVkX1/track.mp3";
  const s = "f8d9a7b6c5e4d3c2";

  const expected = crypto
    .createHash("md5")
    .update(`${YANDEX_SIGN_SALT}${path.slice(1)}${s}`, "utf8")
    .digest("hex");

  assert.equal(generateTrackSign(path, s), expected);
  assert.equal(generateTrackSign(path.slice(1), s), expected);
});

test("parseDownloadInfoXml extracts host, path, ts, and s", () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
    <download-info>
      <host>s412sas.storage.yandex.net</host>
      <path>/rmusic/U2FsdGVkX18test/0123456789abcdef</path>
      <ts>00062a1b2c3d4e5f</ts>
      <s>9876543210fedcba</s>
    </download-info>`;

  const parsed = parseDownloadInfoXml(xml);
  assert.deepEqual(parsed, {
    host: "s412sas.storage.yandex.net",
    path: "/rmusic/U2FsdGVkX18test/0123456789abcdef",
    ts: "00062a1b2c3d4e5f",
    s: "9876543210fedcba"
  });
});

test("parseDownloadInfoXml throws on incomplete XML", () => {
  assert.throws(
    () => parseDownloadInfoXml("<download-info><host>example.net</host></download-info>"),
    /Incomplete download-info XML/
  );
});

test("buildDirectTrackUrl constructs signed MP3 URL", () => {
  const params = {
    host: "s412sas.storage.yandex.net",
    path: "/rmusic/test/track.mp3",
    ts: "00062a1b2c3d4e5f",
    s: "secret_s"
  };

  const url = buildDirectTrackUrl(params);
  const expectedSign = generateTrackSign(params.path, params.s);
  assert.equal(
    url,
    `https://s412sas.storage.yandex.net/get-mp3/${expectedSign}/00062a1b2c3d4e5f/rmusic/test/track.mp3`
  );
});

test("selectBestDownloadInfo prefers highest-bitrate non-preview MP3", () => {
  const entries = [
    { codec: "aac", bitrateInKbps: 256, downloadInfoUrl: "https://example/aac", preview: false },
    { codec: "mp3", bitrateInKbps: 320, downloadInfoUrl: "https://example/mp3-preview", preview: true },
    { codec: "mp3", bitrateInKbps: 192, downloadInfoUrl: "https://example/mp3-192", preview: false },
    { codec: "mp3", bitrateInKbps: 320, downloadInfoUrl: "https://example/mp3-320", preview: false }
  ];

  const best = selectBestDownloadInfo(entries);
  assert.equal(best.downloadInfoUrl, "https://example/mp3-320");
});

test("buildProxiedUrl and buildCoverUrl format URLs correctly", () => {
  const target = "https://api.music.yandex.net/account/status";
  assert.equal(buildProxiedUrl(target, ""), target);
  assert.equal(
    buildProxiedUrl(target, "https://my-proxy.workers.dev/"),
    `https://my-proxy.workers.dev/?url=${encodeURIComponent(target)}`
  );

  assert.equal(
    buildCoverUrl("avatars.yandex.net/get-music-content/123/abc/%%", "200x200"),
    "https://avatars.yandex.net/get-music-content/123/abc/200x200"
  );
});

test("YandexMusicAPI.getTrackStreamUrl resolves direct and proxied MP3 URL", async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (decodeURIComponent(url).includes("/tracks/555/download-info")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          result: [
            {
              codec: "mp3",
              bitrateInKbps: 320,
              preview: false,
              downloadInfoUrl: "https://storage.mds.yandex.net/download-info/123/2"
            }
          ]
        })
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/xml" }),
      text: async () =>
        "<download-info><host>s1.storage.yandex.net</host><path>/rmusic/a/b</path><ts>111</ts><s>222</s></download-info>"
    };
  };

  const api = new YandexMusicAPI({
    token: "y0_secret_token",
    proxyUrl: "https://proxy.example.dev",
    fetchImpl: mockFetch
  });

  const result = await api.getTrackStreamUrl("555");
  const expectedSign = generateTrackSign("/rmusic/a/b", "222");
  const expectedDirect = `https://s1.storage.yandex.net/get-mp3/${expectedSign}/111/rmusic/a/b`;

  assert.equal(result.directUrl, expectedDirect);
  // By default proxyAudio is false so players receive direct CDN URL
  assert.equal(result.streamUrl, expectedDirect);
  assert.equal(result.bitrateInKbps, 320);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.headers.Authorization, "OAuth y0_secret_token");

  // With proxyAudio: true and a public proxy, streamUrl is proxied
  const proxiedResult = await api.getTrackStreamUrl("555", { proxyAudio: true });
  assert.equal(
    proxiedResult.streamUrl,
    `https://proxy.example.dev/?url=${encodeURIComponent(expectedDirect)}`
  );

  // With a localhost proxy, streamUrl stays direct even if proxyAudio is true
  const localApi = new YandexMusicAPI({
    token: "y0_secret_token",
    proxyUrl: "http://localhost:8787",
    fetchImpl: mockFetch
  });
  const localResult = await localApi.getTrackStreamUrl("555", { proxyAudio: true });
  assert.equal(localResult.streamUrl, expectedDirect);
  assert.equal(isLocalProxyUrl("http://localhost:8787"), true);
  assert.equal(isLocalProxyUrl("http://127.0.0.1:8787"), true);
  assert.equal(isLocalProxyUrl("https://my-proxy.workers.dev"), false);
});

test("buildSocketPayload never leaks OAuth token or extra sensitive fields", () => {
  const payload = buildSocketPayload("play", {
    token: "y0_SHOULD_NOT_APPEAR",
    oauthToken: "y0_SHOULD_NOT_APPEAR",
    track: {
      id: "42",
      title: "Tavern Theme",
      artists: "Bard",
      durationMs: 180000,
      coverUrl: "https://avatars.yandex.net/cover/200x200",
      token: "y0_LEAK"
    },
    streamUrl: "https://s1.storage.yandex.net/get-mp3/abc/111/rmusic/a/b",
    time: 12.5,
    volume: 0.7,
    loop: true,
    isPlaying: true
  });

  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes("y0_"));
  assert.equal(payload.action, "play");
  assert.equal(payload.streamUrl, "https://s1.storage.yandex.net/get-mp3/abc/111/rmusic/a/b");
  assert.equal(payload.time, 12.5);
  assert.equal(payload.volume, 0.7);
  assert.equal(payload.loop, true);
});
