// IPC channel names shared by main and preload. One frozen group per
// surface; preload/channels.js lists which ones each bridge uses.
const CHANNELS = Object.freeze({
  APP: Object.freeze({
    GET_VERSION: "app:get-version",
  }),
  SETTINGS_STORAGE: Object.freeze({
    BOOTSTRAP_READ: "settings-storage:bootstrap-read",
    MIGRATE_LEGACY: "settings-storage:migrate-legacy",
    SET_NAMESPACE: "settings-storage:set-namespace",
    DELETE_NAMESPACE: "settings-storage:delete-namespace",
    RESET_SETTINGS: "settings-storage:reset-settings",
    DB_STATS: "settings-storage:db-stats",
    QUIT_DRAIN_REQUEST: "settings-storage:quit-drain-request",
    QUIT_DRAIN_RESULT: "settings-storage:quit-drain-result",
    QUIT_DRAIN_ABORT: "settings-storage:quit-drain-abort",
  }),
  /* A local file a room message links to (#484): open it in its default
     app, or show it in Finder / Explorer. */
  LOCAL_FILE: Object.freeze({
    OPEN: "local-file:open",
    SHOW_IN_FOLDER: "local-file:show-in-folder",
  }),
  ROOM: Object.freeze({
    LIST_ROOMS: "room:list-rooms",
    CREATE_ROOM: "room:create-room",
    RENAME_ROOM: "room:rename-room",
    DELETE_ROOM: "room:delete-room",
    LIST_MEMBERS: "room:list-members",
    ADD_MEMBER: "room:add-member",
    UPDATE_MEMBER: "room:update-member",
    REMOVE_MEMBER: "room:remove-member",
    REVOKE_MEMBER_ACCESS: "room:revoke-member-access",
    ISSUE_INVITE: "room:issue-invite",
    LIST_INVITES: "room:list-invites",
    REVOKE_INVITE: "room:revoke-invite",
    POST_MESSAGE: "room:post-message",
    // Files in a message (#588): uploaded first, then named by the message.
    UPLOAD_FILE: "room:upload-file",
    DISCARD_FILE: "room:discard-file",
    READ_EVENTS: "room:read-events",
    // Message search across rooms (#592): { query, limit? } -> { hits, truncated }.
    SEARCH_MESSAGES: "room:search-messages",
    // The owner's read position (#606): { room_id, read } ->
    // { room_id, unread_count, first_unread_seq, before }.
    SET_ROOM_READ: "room:set-room-read",
    REACT: "room:react",
    // Polls (#647): the owner's vote, and closing a poll.
    VOTE: "room:vote",
    CLOSE_POLL: "room:close-poll",
    // The owner names a thread (#484 BC-T4): { room_id, thread: { seq, title } }.
    RENAME_THREAD: "room:rename-thread",
    LIST_TYPING: "room:list-typing",
    GET_BRIDGE_STATUS: "room:get-bridge-status",
    SET_BRIDGE_ENABLED: "room:set-bridge-enabled",
    LIST_AGENTS: "room:list-agents",
    ADD_AGENT_TO_ROOM: "room:add-agent-to-room",
    UPDATE_AGENT: "room:update-agent",
    REVOKE_AGENT: "room:revoke-agent",
    MERGE_AGENTS: "room:merge-agents",
    // Jumping to an agent's own window (#644): read its focus script, then
    // run it once the owner approved that exact content.
    GET_AGENT_FOCUS: "room:get-agent-focus",
    RUN_AGENT_FOCUS: "room:run-agent-focus",
    // Agent-defined progress, room settings and team meetings.
    LIST_PROGRESS: "room:list-progress",
    REMOVE_PROGRESS: "room:remove-progress",
    SET_ROOM_SETTINGS: "room:set-room-settings",
    LIST_MEETINGS: "room:list-meetings",
    CREATE_MEETING: "room:create-meeting",
    CANCEL_MEETING: "room:cancel-meeting",
    LIST_TOPICS: "room:list-topics",
    UPDATE_TOPIC: "room:update-topic",
    TAG_MESSAGE: "room:tag-message",
    // Reopening an agent's own session from its "session" card (#655).
    REOPEN_AGENT_SESSION: "room:reopen-agent-session",
  }),
  UPDATE: Object.freeze({
    GET_STATE: "update:get-state",
    CHECK_AND_DOWNLOAD: "update:check-and-download",
    INSTALL_NOW: "update:install-now",
    STATE_CHANGED: "update:state-changed",
    GET_AUTO_UPDATE: "update:get-auto-update",
    SET_AUTO_UPDATE: "update:set-auto-update",
  }),
  THEME: Object.freeze({
    SET_BACKGROUND_COLOR: "theme-set-background-color",
    SET_MODE: "theme-set-mode",
  }),
  WINDOW_STATE: Object.freeze({
    HANDLE_ACTION: "window-state-event-handler",
    LISTENER_EVENT: "window-state-event-listener",
    SET_PRESENTATION: "window-state-set-presentation",
  }),
  VOICE: Object.freeze({
    // Local voice input. The renderer records 16 kHz mono PCM and Main hands
    // it to a utilityProcess running SenseVoice (sherpa-onnx). Every payload
    // is a CLOSED "openbridge.voice.v1" envelope validated in Main; audio never
    // leaves the machine on this path.
    GET_STATUS: "voice:get-status",
    INSTALL_MODEL: "voice:install-model",
    REQUEST_MICROPHONE: "voice:request-microphone",
    TRANSCRIBE: "voice:transcribe",
    INSTALL_PROGRESS: "voice:install-progress",
  }),
});

module.exports = { CHANNELS };
