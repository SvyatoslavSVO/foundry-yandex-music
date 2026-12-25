export const MODULE_ID = "foundry-yandex-music";
export const SOCKET_NAME = `module.${MODULE_ID}`;

export const SETTINGS = {
  OAUTH_TOKEN: "oauthToken",
  PROXY_URL: "proxyUrl",
  PROXY_AUDIO: "proxyAudio",
  DEFAULT_VOLUME: "defaultVolume"
};

/**
 * Registers all Foundry VTT module settings.
 * @param {() => void} onConfigChange
 */
export function registerSettings(onConfigChange) {
  game.settings.register(MODULE_ID, SETTINGS.OAUTH_TOKEN, {
    name: "YM.Settings.OAuthToken.Name",
    hint: "YM.Settings.OAuthToken.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => onConfigChange?.()
  });

  game.settings.register(MODULE_ID, SETTINGS.PROXY_URL, {
    name: "YM.Settings.ProxyUrl.Name",
    hint: "YM.Settings.ProxyUrl.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => onConfigChange?.()
  });

  game.settings.register(MODULE_ID, SETTINGS.PROXY_AUDIO, {
    name: "YM.Settings.ProxyAudio.Name",
    hint: "YM.Settings.ProxyAudio.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => onConfigChange?.()
  });

  game.settings.register(MODULE_ID, SETTINGS.DEFAULT_VOLUME, {
    name: "YM.Settings.DefaultVolume.Name",
    hint: "YM.Settings.DefaultVolume.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 1, step: 0.05 },
    default: 0.5,
    onChange: () => onConfigChange?.()
  });
}

/**
 * Reads GM-side API configuration from Foundry settings.
 * Never returns the OAuth token on non-GM clients.
 * @returns {{ token: string, proxyUrl: string, proxyAudio: boolean, defaultVolume: number }}
 */
export function getModuleConfig() {
  const isGM = Boolean(game.user?.isGM);
  return {
    token: isGM ? String(game.settings.get(MODULE_ID, SETTINGS.OAUTH_TOKEN) || "") : "",
    proxyUrl: String(game.settings.get(MODULE_ID, SETTINGS.PROXY_URL) || ""),
    proxyAudio: Boolean(game.settings.get(MODULE_ID, SETTINGS.PROXY_AUDIO)),
    defaultVolume: Number(game.settings.get(MODULE_ID, SETTINGS.DEFAULT_VOLUME) ?? 0.5)
  };
}

/**
 * Enhances the Foundry Settings Config dialog:
 * - Masks the OAuth token input as password
 * - Injects a "Test Connection" button next to the token field
 * @param {HTMLElement|JQuery} html
 * @param {(token: string, proxyUrl: string) => Promise<{ displayName: string, login: string, plus: boolean }>} validateFn
 */
export function enhanceSettingsDialog(html, validateFn) {
  if (!game.user?.isGM) return;

  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;

  const tokenInput = root.querySelector(`input[name="${MODULE_ID}.${SETTINGS.OAUTH_TOKEN}"]`);
  const proxyInput = root.querySelector(`input[name="${MODULE_ID}.${SETTINGS.PROXY_URL}"]`);
  if (!tokenInput) return;

  tokenInput.type = "password";
  tokenInput.autocomplete = "off";

  if (root.querySelector(".ym-test-connection-btn")) return;

  const formGroup = tokenInput.closest(".form-group");
  if (!formGroup) return;

  const buttonRow = document.createElement("div");
  buttonRow.className = "ym-settings-actions";

  const testBtn = document.createElement("button");
  testBtn.type = "button";
  testBtn.className = "ym-test-connection-btn";
  testBtn.innerHTML = `<i class="fas fa-plug"></i> ${game.i18n.localize("YM.Settings.TestConnection")}`;

  const statusSpan = document.createElement("span");
  statusSpan.className = "ym-connection-status";

  testBtn.addEventListener("click", async () => {
    const token = tokenInput.value.trim();
    const proxyUrl = proxyInput ? proxyInput.value.trim() : "";

    if (!token) {
      statusSpan.textContent = game.i18n.localize("YM.Errors.NoToken");
      statusSpan.dataset.state = "error";
      return;
    }

    testBtn.disabled = true;
    statusSpan.textContent = game.i18n.localize("YM.Status.Checking");
    statusSpan.dataset.state = "pending";

    try {
      const account = await validateFn(token, proxyUrl);
      const msg = game.i18n.format("YM.Status.ConnectedAs", {
        name: account.displayName || account.login
      });
      statusSpan.textContent = msg;
      statusSpan.dataset.state = "ok";
      ui.notifications.info(msg);
    } catch (err) {
      statusSpan.textContent = err.message;
      statusSpan.dataset.state = "error";
      ui.notifications.error(err.message);
    } finally {
      testBtn.disabled = false;
    }
  });

  buttonRow.append(testBtn, statusSpan);
  formGroup.appendChild(buttonRow);
}
