import { MODULE_ID } from "./settings.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

function formatTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatDurationMs(ms) {
  return formatTime((Number(ms) || 0) / 1000);
}

/**
 * Main Yandex Music application window built on Foundry VTT ApplicationV2 (v12/v13).
 */
export class YandexMusicApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "foundry-yandex-music-app",
    classes: ["foundry-yandex-music"],
    tag: "section",
    window: {
      title: "YM.App.Title",
      icon: "fas fa-music",
      resizable: true
    },
    position: {
      width: 680,
      height: 640
    },
    actions: {
      switchTab: YandexMusicApp._onSwitchTab,
      search: YandexMusicApp._onSearch,
      playTrack: YandexMusicApp._onPlayTrack,
      importTrack: YandexMusicApp._onImportTrack,
      openPlaylist: YandexMusicApp._onOpenPlaylist,
      playPlaylist: YandexMusicApp._onPlayPlaylist,
      importPlaylist: YandexMusicApp._onImportPlaylist,
      openAlbum: YandexMusicApp._onOpenAlbum,
      closeCollection: YandexMusicApp._onCloseCollection,
      togglePlay: YandexMusicApp._onTogglePlay,
      prevTrack: YandexMusicApp._onPrevTrack,
      nextTrack: YandexMusicApp._onNextTrack,
      toggleLoop: YandexMusicApp._onToggleLoop,
      stopTrack: YandexMusicApp._onStopTrack,
      refreshTab: YandexMusicApp._onRefreshTab,
      syncPlayer: YandexMusicApp._onSyncPlayer
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/yandex-music-app.hbs`,
      scrollable: [".ym-content"]
    }
  };

  /**
   * @param {import("./yandex-api.js").YandexMusicAPI} api
   * @param {import("./player.js").YandexMusicPlayer} player
   */
  constructor(api, player, options = {}) {
    super(options);
    this.api = api;
    this.player = player;

    this.activeTab = "search";
    this.searchQuery = "";
    this.searchType = "all";
    this.searchResults = { tracks: [], albums: [], playlists: [] };
    this.userPlaylists = [];
    this.likedTracks = [];
    this.openedCollection = null; // { title, tracks }
    this.loading = false;
    this.errorMessage = "";
    this._unsubscribe = null;
  }

  async _prepareContext() {
    const isGM = Boolean(game.user?.isGM);
    const hasToken = this.api.hasToken();
    const snapshot = this.player.getSnapshot();

    const decorateTracks = (list) =>
      (list || []).map((t) => ({
        ...t,
        durationLabel: formatDurationMs(t.durationMs),
        isCurrent: snapshot.track && String(snapshot.track.id) === String(t.id)
      }));

    return {
      isGM,
      hasToken,
      activeTab: this.activeTab,
      loading: this.loading,
      errorMessage: this.errorMessage,
      searchQuery: this.searchQuery,
      searchType: this.searchType,
      searchResults: {
        tracks: decorateTracks(this.searchResults.tracks),
        albums: this.searchResults.albums,
        playlists: this.searchResults.playlists
      },
      userPlaylists: this.userPlaylists,
      likedTracks: decorateTracks(this.likedTracks),
      openedCollection: this.openedCollection
        ? {
            title: this.openedCollection.title,
            tracks: decorateTracks(this.openedCollection.tracks)
          }
        : null,
      player: {
        ...snapshot,
        currentTimeLabel: formatTime(snapshot.currentTime),
        durationLabel: formatTime(snapshot.duration),
        volumePercent: Math.round(snapshot.volume * 100)
      }
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);

    if (!this._unsubscribe) {
      this._unsubscribe = this.player.subscribe((snap) => this._updatePlayerBar(snap));
    }

    const form = this.element.querySelector(".ym-search-form");
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      this._performSearch();
    });

    const searchInput = this.element.querySelector('input[name="ym-query"]');
    searchInput?.addEventListener("input", (e) => {
      this.searchQuery = e.target.value;
    });

    const typeSelect = this.element.querySelector('select[name="ym-type"]');
    typeSelect?.addEventListener("change", (e) => {
      this.searchType = e.target.value;
    });

    const volumeSlider = this.element.querySelector(".ym-volume-slider");
    volumeSlider?.addEventListener("input", (e) => {
      this.player.setVolume(Number(e.target.value) / 100);
    });

    const seekSlider = this.element.querySelector(".ym-seek-slider");
    seekSlider?.addEventListener("change", (e) => {
      this.player.seek(Number(e.target.value));
    });
  }

  async _onClose(options) {
    this._unsubscribe?.();
    this._unsubscribe = null;
    return super._onClose(options);
  }

  _updatePlayerBar(snap) {
    if (!this.element) return;
    const seek = this.element.querySelector(".ym-seek-slider");
    if (seek && document.activeElement !== seek) {
      seek.max = String(Math.max(1, Math.floor(snap.duration)));
      seek.value = String(Math.floor(snap.currentTime));
    }
    const curLabel = this.element.querySelector(".ym-time-current");
    if (curLabel) curLabel.textContent = formatTime(snap.currentTime);
    const durLabel = this.element.querySelector(".ym-time-duration");
    if (durLabel) durLabel.textContent = formatTime(snap.duration);

    const playIcon = this.element.querySelector('[data-action="togglePlay"] i');
    if (playIcon) {
      playIcon.className = snap.isPlaying ? "fas fa-pause" : "fas fa-play";
    }
    const loopBtn = this.element.querySelector('[data-action="toggleLoop"]');
    if (loopBtn) {
      loopBtn.classList.toggle("active", Boolean(snap.loop));
    }
  }

  _getCurrentTrackList() {
    if (this.openedCollection) return this.openedCollection.tracks;
    if (this.activeTab === "likes") return this.likedTracks;
    return this.searchResults.tracks;
  }

  async _performSearch() {
    if (!this.api.hasToken()) {
      this.errorMessage = game.i18n.localize("YM.Errors.NoToken");
      this.render();
      return;
    }
    this.loading = true;
    this.errorMessage = "";
    this.openedCollection = null;
    this.render();

    try {
      this.searchResults = await this.api.search(this.searchQuery, this.searchType);
    } catch (err) {
      this.errorMessage = err.message;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  async _loadActiveTab(force = false) {
    if (!this.api.hasToken()) return;

    if (this.activeTab === "playlists" && (force || this.userPlaylists.length === 0)) {
      this.loading = true;
      this.errorMessage = "";
      this.render();
      try {
        this.userPlaylists = await this.api.getUserPlaylists();
      } catch (err) {
        this.errorMessage = err.message;
      } finally {
        this.loading = false;
        this.render();
      }
    } else if (this.activeTab === "likes" && (force || this.likedTracks.length === 0)) {
      this.loading = true;
      this.errorMessage = "";
      this.render();
      try {
        this.likedTracks = await this.api.getLikedTracks(100);
      } catch (err) {
        this.errorMessage = err.message;
      } finally {
        this.loading = false;
        this.render();
      }
    }
  }

  static async _onSwitchTab(event, target) {
    const tab = target.dataset.tab;
    if (!tab) return;
    this.activeTab = tab;
    this.openedCollection = null;
    this.errorMessage = "";
    this.render();
    await this._loadActiveTab(false);
  }

  static async _onRefreshTab() {
    this.openedCollection = null;
    if (this.activeTab === "search") {
      await this._performSearch();
    } else {
      await this._loadActiveTab(true);
    }
  }

  static async _onSearch() {
    await this._performSearch();
  }

  static async _onPlayTrack(event, target) {
    const trackId = target.dataset.trackId;
    const list = this._getCurrentTrackList();
    const track = list.find((t) => String(t.id) === String(trackId));
    if (!track) return;

    try {
      await this.player.playTrack(track, list);
      this.render();
    } catch (err) {
      ui.notifications.error(err.message);
    }
  }

  static async _onImportTrack(event, target) {
    const trackId = target.dataset.trackId;
    const list = this._getCurrentTrackList();
    const track = list.find((t) => String(t.id) === String(trackId));
    if (!track) return;

    try {
      const playlist = await this.player.importTracksToFoundryPlaylist([track], "Yandex Music");
      ui.notifications.info(
        game.i18n.format("YM.Import.TrackSuccess", {
          track: track.title,
          playlist: playlist.name
        })
      );
    } catch (err) {
      ui.notifications.error(err.message);
    }
  }

  static async _onOpenPlaylist(event, target) {
    const { uid, kind } = target.dataset;
    if (!uid || !kind) return;

    this.loading = true;
    this.errorMessage = "";
    this.render();
    try {
      this.openedCollection = await this.api.getPlaylistTracks(uid, kind);
    } catch (err) {
      this.errorMessage = err.message;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  static async _onPlayPlaylist(event, target) {
    const { uid, kind } = target.dataset;
    if (!uid || !kind) return;
    try {
      const col = await this.api.getPlaylistTracks(uid, kind);
      if (col.tracks.length === 0) return;
      await this.player.playTrack(col.tracks[0], col.tracks);
      this.render();
    } catch (err) {
      ui.notifications.error(err.message);
    }
  }

  static async _onImportPlaylist(event, target) {
    const { uid, kind } = target.dataset;
    if (!uid || !kind) return;

    ui.notifications.info(game.i18n.localize("YM.Import.Started"));
    try {
      const col = await this.api.getPlaylistTracks(uid, kind);
      const playlist = await this.player.importTracksToFoundryPlaylist(
        col.tracks,
        `YM: ${col.title}`
      );
      ui.notifications.info(
        game.i18n.format("YM.Import.PlaylistSuccess", {
          count: col.tracks.length,
          playlist: playlist.name
        })
      );
    } catch (err) {
      ui.notifications.error(err.message);
    }
  }

  static async _onOpenAlbum(event, target) {
    const { albumId } = target.dataset;
    if (!albumId) return;

    this.loading = true;
    this.errorMessage = "";
    this.render();
    try {
      this.openedCollection = await this.api.getAlbumTracks(albumId);
    } catch (err) {
      this.errorMessage = err.message;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  static _onCloseCollection() {
    this.openedCollection = null;
    this.render();
  }

  static async _onTogglePlay() {
    await this.player.togglePlayPause();
    this.render();
  }

  static async _onPrevTrack() {
    await this.player.prev();
    this.render();
  }

  static async _onNextTrack() {
    await this.player.next();
    this.render();
  }

  static _onToggleLoop() {
    this.player.toggleLoop();
    this.render();
  }

  static _onStopTrack() {
    this.player.stop();
    this.render();
  }

  static _onSyncPlayer() {
    this.player.requestSync();
    ui.notifications.info(game.i18n.localize("YM.Player.SyncRequested"));
  }
}
