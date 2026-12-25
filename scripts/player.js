import { SOCKET_NAME } from "./settings.js";

/**
 * Strips any sensitive fields and produces a player-safe socket payload.
 * Guarantees OAuth token is never transmitted over Foundry sockets.
 * @param {string} action
 * @param {object} data
 */
export function buildSocketPayload(action, data = {}) {
  const safeTrack = data.track
    ? {
        id: String(data.track.id || ""),
        title: String(data.track.title || ""),
        artists: String(data.track.artists || ""),
        album: String(data.track.album || ""),
        durationMs: Number(data.track.durationMs) || 0,
        coverUrl: String(data.track.coverUrl || "")
      }
    : null;

  const payload = {
    action,
    sentAt: Date.now()
  };

  if (safeTrack) payload.track = safeTrack;
  if (typeof data.streamUrl === "string") payload.streamUrl = data.streamUrl;
  if (typeof data.time === "number") payload.time = Math.max(0, data.time);
  if (typeof data.volume === "number") payload.volume = Math.min(1, Math.max(0, data.volume));
  if (typeof data.loop === "boolean") payload.loop = data.loop;
  if (typeof data.isPlaying === "boolean") payload.isPlaying = data.isPlaying;
  if (typeof data.requesterId === "string") payload.requesterId = data.requesterId;
  if (typeof data.targetUserId === "string") payload.targetUserId = data.targetUserId;

  return payload;
}

/**
 * Synchronized audio player for Yandex Music inside Foundry VTT.
 * GM resolves temporary stream URLs and broadcasts playback commands via game.socket.
 * Connected players receive only the temporary/proxied stream URL and timecode.
 */
export class YandexMusicPlayer {
  /**
   * @param {import("./yandex-api.js").YandexMusicAPI} api
   * @param {number} [initialVolume=0.5]
   * @param {{ proxyAudio?: boolean }} [options]
   */
  constructor(api, initialVolume = 0.5, { proxyAudio = false } = {}) {
    this.api = api;
    this.proxyAudio = Boolean(proxyAudio);
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.volume = Math.min(1, Math.max(0, initialVolume));

    this.state = {
      track: null,
      streamUrl: "",
      isPlaying: false,
      volume: this.audio.volume,
      loop: false,
      queue: [],
      queueIndex: -1
    };

    this._listeners = new Set();
    this._unlockPending = false;
    this._bindAudioEvents();
  }

  setProxyAudio(enabled) {
    this.proxyAudio = Boolean(enabled);
  }

  _bindAudioEvents() {
    this.audio.addEventListener("ended", () => {
      if (this.state.loop) {
        this.audio.currentTime = 0;
        this._safePlay();
        return;
      }
      if (game.user?.isGM && this.state.queueIndex + 1 < this.state.queue.length) {
        this.next();
      } else {
        this.state.isPlaying = false;
        this._notify();
      }
    });

    this.audio.addEventListener("timeupdate", () => this._notify());
    this.audio.addEventListener("loadedmetadata", () => this._notify());
    this.audio.addEventListener("error", () => {
      this.state.isPlaying = false;
      this._notify();
    });
  }

  /**
   * Subscribes to player state updates.
   * @param {(snapshot: object) => void} callback
   * @returns {() => void} unsubscribe
   */
  subscribe(callback) {
    this._listeners.add(callback);
    return () => this._listeners.delete(callback);
  }

  _notify() {
    const snapshot = this.getSnapshot();
    for (const cb of this._listeners) {
      try {
        cb(snapshot);
      } catch (err) {
        console.error("foundry-yandex-music | Player listener error:", err);
      }
    }
  }

  getSnapshot() {
    const duration = Number.isFinite(this.audio.duration)
      ? this.audio.duration
      : (this.state.track?.durationMs || 0) / 1000;
    return {
      track: this.state.track,
      isPlaying: this.state.isPlaying,
      volume: this.state.volume,
      loop: this.state.loop,
      currentTime: this.audio.currentTime || 0,
      duration: duration || 0,
      queueLength: this.state.queue.length,
      queueIndex: this.state.queueIndex,
      canPrev: this.state.queueIndex > 0,
      canNext: this.state.queueIndex >= 0 && this.state.queueIndex + 1 < this.state.queue.length
    };
  }

  /**
   * Registers Foundry socket listener for GM <-> Player sync.
   */
  registerSocket() {
    if (!game.socket) return;

    game.socket.on(SOCKET_NAME, (payload) => {
      if (!payload || typeof payload !== "object") return;
      this._handleSocketMessage(payload);
    });

    if (!game.user?.isGM) {
      this.requestSync();
    }
  }

  /**
   * Player action: requests the current track and timecode from the active GM.
   */
  requestSync() {
    if (game.user?.isGM || !game.socket) return;
    game.socket.emit(
      SOCKET_NAME,
      buildSocketPayload("requestState", { requesterId: game.user?.id || "" })
    );
  }

  _emit(action, data = {}) {
    if (!game.user?.isGM || !game.socket) return;
    game.socket.emit(SOCKET_NAME, buildSocketPayload(action, data));
  }

  async _handleSocketMessage(payload) {
    if (payload.targetUserId && payload.targetUserId !== game.user?.id) return;

    if (payload.action === "requestState") {
      if (game.user?.isGM && this.state.track && this.state.streamUrl) {
        this._emit("syncState", {
          targetUserId: payload.requesterId,
          track: this.state.track,
          streamUrl: this.state.streamUrl,
          time: this.audio.currentTime || 0,
          volume: this.state.volume,
          loop: this.state.loop,
          isPlaying: this.state.isPlaying
        });
      }
      return;
    }

    // Players apply GM broadcasts
    if (game.user?.isGM) return;

    const lagSeconds = payload.sentAt ? Math.max(0, (Date.now() - payload.sentAt) / 1000) : 0;

    switch (payload.action) {
      case "play":
      case "syncState": {
        this.state.track = payload.track || null;
        this.state.streamUrl = payload.streamUrl || "";
        this.state.volume = typeof payload.volume === "number" ? payload.volume : this.state.volume;
        this.state.loop = Boolean(payload.loop);
        this.audio.volume = this.state.volume;
        this.audio.loop = this.state.loop;

        if (this.state.streamUrl) {
          this.audio.src = this.state.streamUrl;
          const targetTime = (payload.time || 0) + (payload.isPlaying ? lagSeconds : 0);
          this._seekWhenReady(targetTime);
          if (payload.isPlaying !== false) {
            this.state.isPlaying = true;
            await this._safePlay();
          } else {
            this.audio.pause();
            this.state.isPlaying = false;
          }
        }
        this._notify();
        break;
      }
      case "pause": {
        this.audio.pause();
        if (typeof payload.time === "number") this.audio.currentTime = payload.time;
        this.state.isPlaying = false;
        this._notify();
        break;
      }
      case "resume": {
        if (typeof payload.time === "number") {
          this.audio.currentTime = payload.time + lagSeconds;
        }
        this.state.isPlaying = true;
        await this._safePlay();
        this._notify();
        break;
      }
      case "stop": {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.state.isPlaying = false;
        this._notify();
        break;
      }
      case "seek": {
        if (typeof payload.time === "number") {
          this.audio.currentTime = payload.time + (this.state.isPlaying ? lagSeconds : 0);
        }
        this._notify();
        break;
      }
      case "volume": {
        if (typeof payload.volume === "number") {
          this.state.volume = payload.volume;
          this.audio.volume = payload.volume;
        }
        this._notify();
        break;
      }
      case "loop": {
        this.state.loop = Boolean(payload.loop);
        this.audio.loop = this.state.loop;
        this._notify();
        break;
      }
    }
  }

  _seekWhenReady(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    if (this.audio.readyState >= 1) {
      this.audio.currentTime = seconds;
      return;
    }
    const onLoaded = () => {
      this.audio.currentTime = seconds;
      this.audio.removeEventListener("loadedmetadata", onLoaded);
    };
    this.audio.addEventListener("loadedmetadata", onLoaded);
  }

  async _safePlay() {
    try {
      await this.audio.play();
      this._unlockPending = false;
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        ui.notifications?.warn(game.i18n.localize("YM.Errors.AutoplayBlocked"));
        this._armAutoplayUnlock();
      } else {
        console.error("foundry-yandex-music | Audio playback failed:", err);
      }
      this.state.isPlaying = false;
    }
  }

  _armAutoplayUnlock() {
    if (this._unlockPending || typeof window === "undefined") return;
    this._unlockPending = true;

    const unlock = async () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      this._unlockPending = false;
      if (!this.state.streamUrl) return;
      try {
        await this.audio.play();
        this.state.isPlaying = true;
        this._notify();
      } catch (err) {
        console.warn("foundry-yandex-music | Unlock playback retry failed:", err);
      }
    };

    window.addEventListener("pointerdown", unlock, { capture: true, once: true });
    window.addEventListener("keydown", unlock, { capture: true, once: true });
  }

  /**
   * GM action: plays a track (optionally replacing the queue).
   * @param {object} track
   * @param {object[]} [queue]
   */
  async playTrack(track, queue = null) {
    if (!game.user?.isGM) return;

    if (Array.isArray(queue) && queue.length > 0) {
      this.state.queue = queue;
      this.state.queueIndex = queue.findIndex((t) => String(t.id) === String(track.id));
      if (this.state.queueIndex === -1) this.state.queueIndex = 0;
    } else if (!this.state.queue.some((t) => String(t.id) === String(track.id))) {
      this.state.queue = [track];
      this.state.queueIndex = 0;
    } else {
      this.state.queueIndex = this.state.queue.findIndex((t) => String(t.id) === String(track.id));
    }

    const { streamUrl } = await this.api.getTrackStreamUrl(track.id, {
      proxyAudio: this.proxyAudio
    });
    this.state.track = track;
    this.state.streamUrl = streamUrl;
    this.state.isPlaying = true;

    this.audio.src = streamUrl;
    this.audio.loop = this.state.loop;
    this.audio.volume = this.state.volume;
    this.audio.currentTime = 0;

    this._emit("play", {
      track,
      streamUrl,
      time: 0,
      volume: this.state.volume,
      loop: this.state.loop,
      isPlaying: true
    });

    await this._safePlay();
    this._notify();
  }

  async togglePlayPause() {
    if (!game.user?.isGM || !this.state.track) return;
    if (this.state.isPlaying) {
      this.audio.pause();
      this.state.isPlaying = false;
      this._emit("pause", { time: this.audio.currentTime || 0 });
    } else {
      this.state.isPlaying = true;
      this._emit("resume", { time: this.audio.currentTime || 0 });
      await this._safePlay();
    }
    this._notify();
  }

  stop() {
    if (!game.user?.isGM) return;
    this.audio.pause();
    this.audio.currentTime = 0;
    this.state.isPlaying = false;
    this._emit("stop");
    this._notify();
  }

  async next() {
    if (!game.user?.isGM) return;
    if (this.state.queueIndex + 1 >= this.state.queue.length) return;
    const nextTrack = this.state.queue[this.state.queueIndex + 1];
    await this.playTrack(nextTrack, this.state.queue);
  }

  async prev() {
    if (!game.user?.isGM) return;
    if (this.state.queueIndex <= 0) return;
    const prevTrack = this.state.queue[this.state.queueIndex - 1];
    await this.playTrack(prevTrack, this.state.queue);
  }

  seek(seconds) {
    if (!game.user?.isGM || !this.state.track) return;
    const clamped = Math.max(0, Number(seconds) || 0);
    this.audio.currentTime = clamped;
    this._emit("seek", { time: clamped });
    this._notify();
  }

  setVolume(volume) {
    const clamped = Math.min(1, Math.max(0, Number(volume) || 0));
    this.state.volume = clamped;
    this.audio.volume = clamped;
    if (game.user?.isGM) {
      this._emit("volume", { volume: clamped });
    }
    this._notify();
  }

  toggleLoop() {
    if (!game.user?.isGM) return;
    this.state.loop = !this.state.loop;
    this.audio.loop = this.state.loop;
    this._emit("loop", { loop: this.state.loop });
    this._notify();
  }

  /**
   * Imports one or more Yandex Music tracks into a native Foundry VTT Playlist.
   * Note: Yandex direct MP3 links are temporary and expire over time.
   * @param {object[]} tracks
   * @param {string} playlistName
   * @returns {Promise<Playlist>}
   */
  async importTracksToFoundryPlaylist(tracks, playlistName) {
    if (!game.user?.isGM) {
      throw new Error("Only GM can import tracks into Foundry playlists.");
    }
    if (!Array.isArray(tracks) || tracks.length === 0) {
      throw new Error("No tracks selected for import.");
    }

    const name = playlistName || "Yandex Music";
    let playlist = game.playlists.find((p) => p.name === name);
    if (!playlist) {
      playlist = await Playlist.create({
        name,
        description: game.i18n.localize("YM.Import.PlaylistDescription"),
        mode: CONST.PLAYLIST_MODES?.SEQUENTIAL ?? 0
      });
    }

    const soundsData = [];
    for (const track of tracks) {
      try {
        const { streamUrl } = await this.api.getTrackStreamUrl(track.id, {
          proxyAudio: this.proxyAudio
        });
        soundsData.push({
          name: `${track.artists} — ${track.title}`,
          path: streamUrl,
          volume: this.state.volume,
          repeat: false
        });
      } catch (err) {
        console.warn(`foundry-yandex-music | Skipped track ${track.id} during import:`, err);
      }
    }

    if (soundsData.length === 0) {
      throw new Error(game.i18n.localize("YM.Errors.ImportFailed"));
    }

    await playlist.createEmbeddedDocuments("PlaylistSound", soundsData);
    return playlist;
  }
}
