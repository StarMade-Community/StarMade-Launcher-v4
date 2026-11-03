import type { Version, DownloadProgress, ModRecord, ModpackManifest, SmdModResource, SmdInstalledUpdateStatus } from './index';

// ─── Remote connection shared shapes ─────────────────────────────────────────

type RemoteReasonCodeShape =
  | 'connected' | 'authenticating' | 'ready'
  | 'auth_failed' | 'timeout' | 'connect_failed' | 'socket_error'
  | 'protocol_timeout' | 'registry_unavailable'
  | 'not_ready' | 'invalid_command' | 'send_failed'
  | 'closed' | 'disconnected' | 'replaced'
  | 'ssh_connect_failed' | 'ssh_command_failed'
  | 'docker_unavailable' | 'docker_connect_failed' | 'docker_container_missing' | 'docker_command_failed';

/** Point-in-time CPU/memory sample for a running server. */
interface ServerMetricsSampleShape {
  ok: boolean;
  timestamp: number;
  source: 'local' | 'docker' | 'ssh' | 'unavailable';
  cpuPercent?: number;
  cpuCores?: number;
  memoryBytes?: number;
  memoryLimitBytes?: number;
  memoryPercent?: number;
  netRxBytes?: number;
  netTxBytes?: number;
  pids?: number;
  uptimeMs?: number;
  scopeLabel?: string;
  error?: string;
}

interface RemoteConnectionStatusShape {
  serverId: string;
  backend?: 'starmote' | 'azure-vm' | 'docker';
  connected: boolean;
  state?: 'idle' | 'connecting' | 'connected' | 'authenticating' | 'ready' | 'error';
  isReady?: boolean;
  host?: string;
  port?: number;
  username?: string;
  connectedAt?: string;
  error?: string;
  reasonCode?: RemoteReasonCodeShape;
}

declare global {
  interface Window {
    /** IPC bridge exposed by the Electron preload script. Undefined in plain browser environments. */
    launcher: {
      /** App-level APIs */
      app: {
        /** Returns the Electron userData directory path. */
        getUserDataPath: () => Promise<string>;
        /** Returns the absolute default parent directory for new installations/servers. */
        getDefaultGameDir: (isServer: boolean) => Promise<string>;
        /** Resolves a possibly-relative managed installation path to an absolute path. */
        resolveManagedPath: (targetPath: string) => Promise<string>;
        /** Returns total system RAM in MB. */
        getSystemMemory: () => Promise<number>;
        /** Returns server panel schema JSON used by config editors. */
        getServerPanelSchema: () => Promise<unknown>;
        /** Whether the launcher was started by Steam in Big Picture / Gaming Mode. */
        isSteamGamingMode: () => Promise<boolean>;
        /** Pending Steam friend join (`version` is the host's game version), or null. */
        getPendingSteamJoin: () => Promise<{ version?: string } | null>;
        clearPendingSteamJoin: () => Promise<void>;
        /** Fires when an already-open launcher receives a new Steam friend join. Returns an unsubscribe. */
        onSteamJoinRequested: (cb: () => void) => () => void;
      };

      /** Third-party licenses APIs */
      licenses: {
        /** List bundled third-party license files. */
        list: () => Promise<Array<{ fileName: string; sizeBytes: number; modifiedMs: number }>>;
        /** Read one bundled third-party license file by file name. */
        read: (fileName: string) => Promise<{ content: string; error?: string }>;
        /** Copy bundled third-party license files to userData. */
        copyToUserData: () => Promise<{ success: boolean; copiedCount: number; destinationDir?: string; error?: string }>;
      };

      window: {
        /** Minimize the application window */
        minimize: () => void;
        /** Hide the application window without quitting the app */
        hide: () => void;
        /** Toggle maximize / restore the application window */
        maximize: () => void;
        /** Close the application window */
        close: () => void;
        /** Open Server Panel in a dedicated pop-out window. */
        openServerPanel: (serverId?: string, serverName?: string) => Promise<{ success: boolean; error?: string }>;
        /**
         * Subscribe to maximized-state changes.
         * @returns A cleanup function that removes the listener when called.
         */
        onMaximizedChanged: (cb: (isMaximized: boolean) => void) => () => void;
      };

      /** Persistent JSON store — backed by a file in Electron's userData directory. */
      store: {
        /** Retrieve a top-level value by key. Resolves to `undefined` if the key does not exist. */
        get: (key: string) => Promise<unknown>;
        /** Persist a value under the given key. */
        set: (key: string, value: unknown) => Promise<void>;
        /** Remove a key from the store. */
        delete: (key: string) => Promise<void>;
        /**
         * Wipe all persisted data (accounts, installations, settings, etc.) and
         * restart the launcher.  This is a destructive / factory-reset operation.
         */
        clearAll: () => Promise<{ success: boolean; error?: string }>;
      };

      /** Version manifest API — Phase 3. */
      versions: {
        /**
         * Fetch all available StarMade versions from the CDN build indexes.
         * @param invalidate  Pass `true` to bypass the in-process TTL cache.
         */
        fetch: (invalidate?: boolean) => Promise<Version[]>;
      };

      news: {
        /** Fetch the Steam news feed as raw RSS XML via the main process (no CORS). */
        fetch: () => Promise<{ success: boolean; xml?: string; error?: string }>;
      };

      /** Game download API — Phase 3. */
      download: {
        /**
         * Start downloading game files for the given build path into `targetDir`.
         * Returns immediately; progress is delivered via `onProgress` / `onComplete` / `onError`.
         */
        start: (installationId: string, buildPath: string, targetDir: string) => Promise<{ started: boolean }>;
        /** Cancel an in-progress download. Safe to call when no download is running. */
        cancel: (installationId: string) => Promise<void>;
        /** Subscribe to live progress events. Returns a cleanup function. */
        onProgress: (cb: (progress: DownloadProgress) => void) => () => void;
        /** Subscribe to download-complete events. Returns a cleanup function. */
        onComplete: (cb: (payload: { installationId: string }) => void) => () => void;
        /** Subscribe to download-error events. Returns a cleanup function. */
        onError: (cb: (payload: { installationId: string; error: string }) => void) => () => void;
      };

      /** Java management API — Phase 4. */
      java: {
        /** List all detected Java runtimes (bundled + system). */
        list: () => Promise<{
          bundled: Array<{ version: string; path: string; source: string }>;
          system: Array<{ version: string; path: string; source: string }>;
        }>;
        /** Download and install a Java runtime (8 or 21). */
        download: (version: 8 | 21 | 25) => Promise<{ success: boolean; path?: string; error?: string }>;
        /**
         * Ensure a usable Java for the version is available, downloading only if
         * needed. `preferredPath` (e.g. an install's customJavaPath) is kept when
         * still valid, reported via `usedPreferred`.
         */
        ensure: (
          version: 8 | 21 | 25,
          preferredPath?: string,
          installationPath?: string,
        ) => Promise<{ success: boolean; path?: string; downloaded?: boolean; usedPreferred?: boolean; error?: string }>;
        /** Scan for system-installed Java versions. */
        detect: () => Promise<Array<{ version: string; path: string; source: string }>>;
        /** Get default Java paths for jre8 and jre21. */
        getDefaultPaths: () => Promise<{ jre8Path: string; jre21Path: string; jre25Path: string }>;
        /** Find the java executable inside a given folder (JRE/JDK root). */
        findExecutable: (folderPath: string) => Promise<string>;
      };

      /** Game launching API — Phase 5. */
      game: {
        /** Launch a game or server. */
        launch: (options: {
          installationId: string;
          installationPath: string;
          starMadeVersion: string;
          minMemory?: number;
          maxMemory?: number;
          jvmArgs?: string;
          customJavaPath?: string;
          isServer?: boolean;
          serverPort?: number;
          /** Active account id — used to inject the registry auth token into the game process. */
          activeAccountId?: string;
          /** Server address for `-uplink` (direct connect to a world/server). */
          uplink?: string;
          /** Port for the `-uplink` server. */
          uplinkPort?: number;
          /** Mod IDs to pass as a comma-separated list after the `-uplink` port. */
          modIds?: string[];
        }) => Promise<{ success: boolean; pid?: number; error?: string }>;
        /** Stop a running game or server. */
        stop: (installationId: string) => Promise<{ success: boolean }>;
        /** Check if a game/server is running. */
        status: (installationId: string) => Promise<{ running: boolean; pid?: number; uptime?: number }>;
        /** Get all running games/servers. */
        listRunning: () => Promise<Array<{ installationId: string; pid?: number; isServer: boolean; uptime: number }>>;
        /** Get tracked play-time totals (ms) keyed by installation id. */
        getPlayTimeTotals: (installationIds?: string[]) => Promise<{ byInstallationId: Record<string, number>; totalMs: number }>;
        /** Get log file path for a running game. */
        getLogPath: (installationId: string) => Promise<string | null>;
        /** List categorized log files from an installation's logs folder. */
        listLogFiles: (installationPath: string) => Promise<{
          categories: Array<{
            id: string;
            label: string;
            files: Array<{
              fileName: string;
              relativePath: string;
              sizeBytes: number;
              modifiedMs: number;
              categoryId: string;
              categoryLabel: string;
            }>;
          }>;
          defaultRelativePath: string | null;
        }>;
        /** Read the tail of one log file from an installation's logs folder. */
        readLogFile: (installationPath: string, relativePath: string, maxBytes?: number) => Promise<{
          content: string;
          truncated: boolean;
          error?: string;
        }>;
        /** Open log directory in file manager. */
        openLogLocation: (installationPath: string) => Promise<{ success: boolean }>;
        /** Delete all files/directories inside an installation's logs folder. */
        clearLogFiles: (installationPath: string) => Promise<{ success: boolean; deletedCount: number; error?: string }>;
        /** Get GraphicsInfo.txt content if it exists. */
        getGraphicsInfo: (installationPath: string) => Promise<string | null>;
        /** Read a value from server.cfg by key (e.g. MAX_CLIENTS). */
        readServerConfigValue: (installationPath: string, key: string) => Promise<string | null>;
        /** List parsed key/value entries from server.cfg. */
        listServerConfigValues: (installationPath: string) => Promise<Array<{ key: string; value: string; comment: string | null }>>;
        /** Set a value in server.cfg by key (e.g. MAX_CLIENTS). */
        writeServerConfigValue: (installationPath: string, key: string, value: string) => Promise<{ success: boolean; error?: string }>;
        /** Read installation GameConfig.xml file content. */
        readGameConfigXml: (installationPath: string) => Promise<string | null>;
        /** Write installation GameConfig.xml file content. */
        writeGameConfigXml: (installationPath: string, xmlContent: string) => Promise<{ success: boolean; error?: string }>;
        /** List entries in an installation directory (relative path). */
        listInstallationFiles: (installationPath: string, relativeDir?: string) => Promise<Array<{
          name: string;
          relativePath: string;
          isDirectory: boolean;
          sizeBytes: number;
          modifiedMs: number;
          isEditableText: boolean;
          nonEditableReason?: string;
        }>>;
        /** Read a text file from an installation directory. */
        readInstallationFile: (installationPath: string, relativePath: string) => Promise<{ content: string; error?: string }>;
        /** Write a text file in an installation directory. */
        writeInstallationFile: (installationPath: string, relativePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
        /** Rename a file/directory in an installation directory. */
        renameInstallationPath: (
          installationPath: string,
          relativePath: string,
          nextName: string,
        ) => Promise<{ success: boolean; oldRelativePath?: string; newRelativePath?: string; error?: string }>;
        /** Copy a file/directory into a destination directory in an installation. */
        copyInstallationPath: (
          installationPath: string,
          sourceRelativePath: string,
          destinationDir: string,
        ) => Promise<{ success: boolean; sourceRelativePath?: string; destinationRelativePath?: string; error?: string }>;
        /** Move a file/directory into a destination directory in an installation. */
        moveInstallationPath: (
          installationPath: string,
          sourceRelativePath: string,
          destinationDir: string,
        ) => Promise<{ success: boolean; sourceRelativePath?: string; destinationRelativePath?: string; error?: string }>;
        /** Delete a file/directory from an installation. */
        deleteInstallationPath: (
          installationPath: string,
          relativePath: string,
        ) => Promise<{ success: boolean; deletedRelativePath?: string; error?: string }>;
        /** Subscribe to game log events. Returns a cleanup function. */
        onLog: (cb: (data: { installationId: string; level: string; message: string }) => void) => () => void;
        /**
         * Send a line of text to a running server's stdin (console input).
         * Used to send admin commands such as server_message_broadcast.
         */
        sendServerCommand: (installationId: string, line: string) => Promise<{ success: boolean; error?: string }>;
        /** List chat log files from an installation's chatlogs directory. */
        listChatFiles: (installationPath: string) => Promise<Array<{
          fileName: string;
          channelId: string;
          channelLabel: string;
          channelType: 'general' | 'faction' | 'direct' | 'custom';
          sizeBytes: number;
          modifiedMs: number;
        }>>;
        /** Read the tail of a chat log file from the chatlogs directory. */
        readChatFile: (installationPath: string, fileName: string, maxBytes?: number) => Promise<{
          content: string;
          truncated: boolean;
          error?: string;
        }>;
        /** Subscribe to live chat messages from a running server. Returns a cleanup function. */
        onChatMessage: (cb: (data: {
          installationId: string;
          sender: string;
          receiverType: string;
          receiver: string;
          text: string;
          timestamp: string;
        }) => void) => () => void;
        /**
         * Read the `launcher-session.json` file written by the game into the
         * installation directory.  Returns the parsed object or `null` when the
         * file does not exist or cannot be read.
         */
        readSession: (installationPath: string) => Promise<{
          sessionType: 'singleplayer' | 'multiplayer';
          serverAddress: string;
          serverPort: number;
          modIds?: string[];
          timestamp: string;
        } | null>;
      };

      /**
       * Remote connection APIs – supports multiple backends (StarMote, Azure VM, …).
       * Present when StarMote rollout is enabled; the same API surface is used for all backends.
       */
      starmote?: {
        /** Open a remote session for a server profile. Pass `backend` to select the transport. */
        connect: (payload: {
          serverId: string;
          host: string;
          port: number;
          backend?: 'starmote' | 'azure-vm' | 'docker';
          username?: string;
          clientVersion?: string;
          activeAccountId?: string;
          // Azure VM / SSH
          sshPort?: number;
          sshKeyPath?: string;
          sshPassword?: string;
          screenSessionName?: string;
          serverRootPath?: string;
          // Docker
          dockerHost?: string;
          dockerContainer?: string;
        }) => Promise<{
          success: boolean;
          status?: RemoteConnectionStatusShape;
          error?: string;
        }>;

        /** Close an active remote session for a server profile. */
        disconnect: (serverId: string) => Promise<{
          success: boolean;
          status?: RemoteConnectionStatusShape;
          error?: string;
        }>;

        /** Send a versioned admin command through a ready remote session. */
        sendAdminCommand: (payload: {
          version: 1;
          serverId: string;
          command: string;
        }) => Promise<{
          success: boolean;
          status?: RemoteConnectionStatusShape;
          error?: string;
          reasonCode?: RemoteReasonCodeShape;
        }>;

        /** Fetch remote connection status for one profile or all profiles. */
        getStatus: (serverId?: string) => Promise<{
          statuses: RemoteConnectionStatusShape[];
        }>;

        /** Subscribe to remote connection status changes. Returns a cleanup function. */
        onStatusChanged: (cb: (status: RemoteConnectionStatusShape) => void) => () => void;

        /** Subscribe to runtime output lines from remote sessions. Returns a cleanup function. */
        onRuntimeEvent: (cb: (event: {
          version: 1;
          serverId: string;
          line: string;
          source: 'framed-packet' | 'text-fallback' | 'ssh-stdout' | 'ssh-stderr';
          commandId?: number;
        }) => void) => () => void;
      };

      /** Server performance metrics. Always present (works for local and remote servers). */
      serverMetrics?: {
        /** Sample CPU/memory for a running server (local process, Docker container, or SSH host). */
        get: (payload: {
          serverId: string;
          backend?: 'starmote' | 'azure-vm' | 'docker';
          isRemote?: boolean;
          uptimeMs?: number;
        }) => Promise<ServerMetricsSampleShape>;
      };

      /** Dialog APIs */
      dialog: {
        /** Open folder picker dialog. Returns selected path or null if canceled. */
        openFolder: (defaultPath?: string) => Promise<string | null>;
        /** Open file picker dialog. Returns selected path or null if canceled. */
        openFile: (defaultPath?: string, type?: 'image' | 'java' | 'modpack' | 'sment') => Promise<string | null>;
      };

      /** Shell APIs */
      shell: {
        /** Open a path in the native file manager. */
        openPath: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
        /** Open a URL in the system default browser (http/https only). */
        openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
      };

      /** Installation file management APIs */
      installation: {
        /**
         * Recursively delete all files at the given path.
         * Returns `{ success: true }` when done (or when the directory was already absent),
         * or `{ success: false, error }` on failure.
         */
        deleteFiles: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
        /**
         * Create a compressed (.zip) backup of the installation directory.
         * Returns `{ success: true, backupPath }` on success or `{ success: false, error }` on failure.
         */
        backup: (
          installationPath: string,
          installationId: string,
          installationName: string,
        ) => Promise<{ success: boolean; backupPath?: string; error?: string }>;
        /**
         * Restore an installation from a compressed backup.
         * Returns `{ success: true }` or `{ success: false, error }`.
         */
        restore: (
          backupPath: string,
          targetPath: string,
        ) => Promise<{ success: boolean; error?: string }>;
        /**
         * List available backups for an installation (newest first).
         */
        listBackups: (
          installationId: string,
        ) => Promise<Array<{ name: string; path: string; createdAt: string; sizeBytes: number }>>;
      };

      /** Background image APIs */
      backgrounds: {
        /** List available background image paths (file:// URLs). */
        list: () => Promise<string[]>;
        /** Returns the pinned launcher background URL, if one is configured. */
        getPreferred: () => Promise<string | null>;
      };

      /** Screenshot management APIs */
      screenshots: {
        /** List PNG screenshots from an installation's screenshots folder. */
        list: (installationPath: string) => Promise<{
          screenshotsDir: string;
          screenshots: Array<{
            name: string;
            path: string;
            fileUrl: string;
            sizeBytes: number;
            modifiedMs: number;
            width: number;
            height: number;
          }>;
        }>;
        /** Copy a screenshot image to the system clipboard. */
        copyToClipboard: (installationPath: string, screenshotPath: string) => Promise<{ success: boolean; error?: string }>;
        /** Open the folder containing a screenshot in the native file manager. */
        openContainingFolder: (installationPath: string, screenshotPath: string) => Promise<{ success: boolean; error?: string }>;
        /** Delete a screenshot from the installation screenshots folder. */
        delete: (installationPath: string, screenshotPath: string) => Promise<{ success: boolean; error?: string }>;
        /** Copy a screenshot to launcher backgrounds and pin it as preferred. */
        setAsLauncherBackground: (installationPath: string, screenshotPath: string) => Promise<{ success: boolean; url?: string; error?: string }>;
        /** Copy a screenshot to installation data/image-resource/loading-screens. */
        setAsLoadingScreen: (
          sourceInstallationPath: string,
          screenshotPath: string,
          targetInstallationPath?: string,
        ) => Promise<{ success: boolean; destinationPath?: string; error?: string }>;
      };

      /** Mods management APIs */
      mods: {
        /** List mod jars from an installation's mods folder. */
        list: (installationPath: string) => Promise<{
          modsDir: string;
          mods: ModRecord[];
        }>;
        /** Browse StarMade Dock StarLoader mods. */
        listSmdMods: (searchQuery?: string) => Promise<{
          success: boolean;
          mods: SmdModResource[];
          error?: string;
        }>;
        /** Install or update a StarMade Dock mod by resource id. */
        installOrUpdateFromSmd: (
          installationPath: string,
          resourceId: number,
          enabled?: boolean,
        ) => Promise<{ success: boolean; mod?: ModRecord; error?: string }>;
        /** Check installed SMD mods for available updates. */
        checkSmdUpdates: (
          installed: Array<{ resourceId: number; smdVersion: string }>,
        ) => Promise<{ success: boolean; updates: SmdInstalledUpdateStatus[]; error?: string }>;
        /** Delete a mod jar from an installation. */
        remove: (installationPath: string, relativePath: string) => Promise<{ success: boolean; error?: string }>;
        /** Deprecated: StarMade manages mod enable/disable state in-game. */
        setEnabled: (
          installationPath: string,
          relativePath: string,
          enabled: boolean,
        ) => Promise<{ success: boolean; relativePath?: string; error?: string }>;
        /** Export a link-only modpack manifest JSON. */
        exportModpack: (
          installationPath: string,
          outputPath: string,
          options?: { name?: string; sourceInstallation?: ModpackManifest['sourceInstallation'] },
        ) => Promise<{ success: boolean; outputPath?: string; exportedCount?: number; skippedCount?: number; error?: string }>;
        /** Import a modpack manifest and download listed mods. */
        importModpack: (
          installationPath: string,
          manifestPath: string,
        ) => Promise<{
          success: boolean;
          downloadedCount?: number;
          skippedCount?: number;
          failedCount?: number;
          failures?: string[];
          error?: string;
        }>;
      };

      /** Blueprint / Template Catalog APIs — all accept an explicit catalogPath. */
      catalog: {
        list: (catalogPath: string, invalidate?: boolean) => Promise<{
          catalogPath: string;
          blueprints: Array<{
            name: string;
            type: string;
            classification?: string;
            boundingBox?: { min: [number, number, number]; max: [number, number, number] };
            elementCount?: number;
            sizeBytes: number;
            modifiedMs: number;
            dockedCount: number;
          }>;
          exported: Array<{ fileName: string; sizeBytes: number; modifiedMs: number }>;
          templates: Array<{ fileName: string; sizeBytes: number; modifiedMs: number }>;
          error?: string;
        }>;
        listInstallation: (installationPath: string, invalidate?: boolean) => Promise<{
          catalogPath: string;
          blueprints: Array<{
            name: string;
            type: string;
            classification?: string;
            boundingBox?: { min: [number, number, number]; max: [number, number, number] };
            elementCount?: number;
            sizeBytes: number;
            modifiedMs: number;
            dockedCount: number;
          }>;
          exported: Array<{ fileName: string; sizeBytes: number; modifiedMs: number }>;
          templates: Array<{ fileName: string; sizeBytes: number; modifiedMs: number }>;
          error?: string;
        }>;
        deploy: (catalogPath: string, items: Array<{ kind: string; name?: string; fileName?: string }>, targetPaths: string[], overwrite?: boolean) => Promise<{ success: boolean; copiedCount?: number; skippedCount?: number; errors?: string[] }>;
        import: (catalogPath: string, installationPath: string, items: Array<{ kind: string; name?: string; fileName?: string }>, overwrite?: boolean) => Promise<{ success: boolean; copiedCount?: number; skippedCount?: number; errors?: string[] }>;
        delete: (catalogPath: string, item: { kind: string; name?: string; fileName?: string }) => Promise<{ success: boolean; error?: string }>;
        importSment: (catalogPath: string, smentPath: string) => Promise<{ success: boolean; copiedCount?: number; errors?: string[] }>;
        exportSment: (rootPath: string, blueprintName: string, destDir: string) => Promise<{ success: boolean; filePath?: string; error?: string }>;
        syncDiff: (catalogPath: string, installationPath: string, kinds: Array<'blueprint' | 'exported' | 'template'>) => Promise<{
          items: Array<{ ref: { kind: string; name?: string; fileName?: string }; label: string; status: 'new' | 'modified' | 'up-to-date'; catalogModifiedMs: number; installModifiedMs: number }>;
          newCount: number; modifiedCount: number; upToDateCount: number; error?: string;
        }>;
        syncApply: (catalogPath: string, items: Array<{ kind: string; name?: string; fileName?: string }>, targetPath: string, overwrite?: boolean, direction?: 'deploy' | 'import') => Promise<{ success: boolean; copiedCount?: number; skippedCount?: number; errors?: string[] }>;
        onSyncProgress: (callback: (progress: { percent: number; currentItem: string; copiedCount: number; totalCount: number }) => void) => () => void;
      };

      /** Icon image APIs */
      icons: {
        /** List available icon image paths (file:// URLs). */
        list: () => Promise<string[]>;
        /** Import a custom icon into the user icons folder. */
        import: (sourcePath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
      };

      /** Account authentication APIs */
      auth: {
        /**
         * Authenticate with the StarMade registry.
         * Returns a safe summary — the raw token is held only in the main process.
         */
        login: (username: string, password: string) => Promise<{
          success: boolean;
          accountId?: string;
          username?: string;
          uuid?: string;
          expiresIn?: number;
          error?: string;
        }>;
        /** Log out an account and clear its stored tokens. */
        logout: (accountId: string) => Promise<{ success: boolean }>;
        /** Refresh the access token for an account. */
        refresh: (accountId: string) => Promise<{
          success: boolean;
          accountId?: string;
          username?: string;
          expiresIn?: number;
          error?: string;
        }>;
        /** Register a new StarMade registry account. */
        register: (
          username: string,
          email: string,
          password: string,
          subscribeToNewsletter: boolean,
        ) => Promise<{ success: boolean; error?: string }>;
        /**
         * Get the current auth status for an account without a network call.
         */
        getStatus: (accountId: string) => Promise<{ authenticated: boolean; expired: boolean }>;
      };

      /** Legacy installation detection APIs */
      legacy: {
        /** Scan the current and sub-directories for legacy StarMade installations (containing StarMade.jar). */
        scan: () => Promise<string[]>;
        /** Scan a specific folder (and its sub-directories) for legacy StarMade installations. */
        scanFolder: (folderPath: string) => Promise<string[]>;
        /** Read and parse the version from a legacy install's version.txt. Returns the version string or null. */
        readVersion: (installPath: string) => Promise<string | null>;
        /**
         * Subscribe to first-startup legacy scan results pushed by the main process.
         * Returns a cleanup function.
         */
        onScanResult: (cb: (paths: string[]) => void) => (() => void);
      };

      /** Launcher auto-updater APIs */
      updater: {
        /** Get the current running launcher version string (e.g. "4.0.0"). */
        getVersion: () => Promise<string>;
        /**
         * Manually trigger an update check against GitHub releases.
         * Pass `includePreReleases: true` to include pre-release versions.
         * Resolves with update info (available, latestVersion, etc.).
         */
        checkForUpdates: (options?: { includePreReleases?: boolean }) => Promise<{
          available: boolean;
          latestVersion: string;
          currentVersion: string;
          releaseNotes: string;
          downloadUrl: string;
          assetUrl?: string;
          assetName?: string;
          isPreRelease?: boolean;
        }>;
        forceUpdate: (options?: { includePreReleases?: boolean }) => Promise<{
          available: boolean;
          latestVersion: string;
          currentVersion: string;
          releaseNotes: string;
          downloadUrl: string;
          assetUrl?: string;
          assetName?: string;
          isPreRelease?: boolean;
        }>;
        /**
         * Download the update installer asset.
         * Progress events arrive via onDownloadProgress.
         * Resolves with the local path to the downloaded file on success.
         */
        downloadUpdate: (
          assetUrl: string,
          assetName: string,
        ) => Promise<{ success: boolean; installerPath?: string; error?: string }>;
        /**
         * Execute the downloaded installer and quit the launcher.
         * Falls back to opening the releases page in the browser on failure.
         */
        installUpdate: (
          installerPath: string,
        ) => Promise<{ success: boolean; error?: string }>;
        /** Open the GitHub releases page in the default browser. */
        openReleasesPage: () => Promise<void>;
        /** Subscribe to live download-progress events. Returns a cleanup function. */
        onDownloadProgress: (
          cb: (progress: { bytesReceived: number; totalBytes: number; percent: number }) => void,
        ) => () => void;
        /**
         * Subscribe to update-available events pushed by the main process on
         * startup.  Returns a cleanup function.
         */
        onUpdateAvailable: (cb: (info: {
          available: boolean;
          latestVersion: string;
          currentVersion: string;
          releaseNotes: string;
          downloadUrl: string;
          assetUrl?: string;
          assetName?: string;
          isPreRelease?: boolean;
        }) => void) => () => void;
      };

      /** Launcher data backup / restore APIs */
      backup: {
        /** Create a timestamped backup of the launcher userData directory. */
        create: () => Promise<{ success: boolean; backupPath?: string; error?: string }>;
        /** List available backups, newest first. */
        list: () => Promise<Array<{ name: string; path: string; date: string }>>;
        /** Restore a backup from the given path and restart the launcher. */
        restore: (backupPath: string) => Promise<{ success: boolean; error?: string }>;
      };

      /** Remote file access APIs (FTP/SFTP) */
      remoteFiles?: {
        setSession: (payload: {
          serverId: string;
          protocol: 'ftp' | 'sftp';
          host: string;
          port: number;
          username: string;
          password?: string;
          sshKeyPath?: string;
          rootPath: string;
        }) => Promise<{ success: boolean; error?: string }>;
        clearSession: (serverId: string) => Promise<void>;
        listFiles: (serverId: string, relPath: string) => Promise<Array<{
          name: string;
          relativePath: string;
          isDirectory: boolean;
          sizeBytes: number;
          isEditableText: boolean;
          nonEditableReason?: string;
        }>>;
        readFile: (serverId: string, relPath: string, maxBytes?: number) => Promise<{
          content: string;
          truncated: boolean;
          error?: string;
        }>;
        writeFile: (serverId: string, relPath: string, content: string) => Promise<{ success: boolean; error?: string }>;
        renameFile: (serverId: string, oldRelPath: string, newRelPath: string) => Promise<{ success: boolean; error?: string }>;
        copyFile: (serverId: string, srcRelPath: string, dstRelPath: string) => Promise<{ success: boolean; error?: string }>;
        moveFile: (serverId: string, srcRelPath: string, dstRelPath: string) => Promise<{ success: boolean; error?: string }>;
        deleteFile: (serverId: string, relPath: string) => Promise<{ success: boolean; error?: string }>;
        listServerConfigValues: (serverId: string) => Promise<Array<{ key: string; value: string; comment: string | null }>>;
        writeServerConfigValue: (serverId: string, key: string, value: string) => Promise<{ success: boolean; error?: string }>;
        readConfigXml: (serverId: string) => Promise<string>;
        writeConfigXml: (serverId: string, xmlContent: string) => Promise<{ success: boolean; error?: string }>;
        listLogFiles: (serverId: string) => Promise<{
          categories: Array<{
            id: string;
            label: string;
            files: Array<{
              fileName: string;
              relativePath: string;
              sizeBytes: number;
              modifiedMs: number;
              categoryId: string;
              categoryLabel: string;
            }>;
          }>;
          defaultRelativePath: string | null;
        }>;
        readLogFile: (serverId: string, relPath: string, maxBytes?: number) => Promise<{
          content: string;
          truncated: boolean;
          error?: string;
        }>;
      };
    };
  }
}

export {};


