import { YandexMusicAPI } from "./yandex-api.js";
import { YandexMusicPlayer } from "./player.js";
import { YandexMusicApp } from "./app.js";
import {
  MODULE_ID,
  registerSettings,
  getModuleConfig,
  enhanceSettingsDialog
} from "./settings.js";

let apiInstance = null;
let playerInstance = null;
let appInstance = null;

function syncApiConfig() {
  if (!apiInstance) return;
  const cfg = getModuleConfig();
  apiInstance.setConfig({ token: cfg.token, proxyUrl: cfg.proxyUrl });
  if (playerInstance) {
    playerInstance.setProxyAudio(cfg.proxyAudio);
    if (Number.isFinite(cfg.defaultVolume)) {
      playerInstance.setVolume(cfg.defaultVolume);
    }
  }
}

export function openYandexMusicApp() {
  if (!appInstance) {
    appInstance = new YandexMusicApp(apiInstance, playerInstance);
  }
  appInstance.render({ force: true });
}

Hooks.once("init", () => {
  registerSettings(syncApiConfig);
});

Hooks.once("ready", () => {
  const cfg = getModuleConfig();
  apiInstance = new YandexMusicAPI({
    token: cfg.token,
    proxyUrl: cfg.proxyUrl
  });
  playerInstance = new YandexMusicPlayer(apiInstance, cfg.defaultVolume, {
    proxyAudio: cfg.proxyAudio
  });
  playerInstance.registerSocket();

  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api = {
      open: openYandexMusicApp,
      client: apiInstance,
      player: playerInstance
    };
  }
});

Hooks.on("renderSettingsConfig", (app, html) => {
  enhanceSettingsDialog(html, async (token, proxyUrl) => {
    const tester = new YandexMusicAPI({ token, proxyUrl });
    return tester.validateToken();
  });
});

/**
 * Adds an "Open Yandex Music" button to the Playlists Directory sidebar.
 * Compatible with both Foundry v12 (jQuery html) and v13 (native HTMLElement).
 */
Hooks.on("renderPlaylistDirectory", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector(".ym-open-btn")) return;

  const actionsContainer =
    root.querySelector(".header-actions") || root.querySelector(".directory-header");
  if (!actionsContainer) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ym-open-btn";
  btn.innerHTML = `<i class="fas fa-music"></i> ${game.i18n.localize("YM.Sidebar.OpenButton")}`;
  btn.addEventListener("click", () => openYandexMusicApp());

  actionsContainer.appendChild(btn);
});
