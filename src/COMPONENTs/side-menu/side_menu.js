import { useSurfaceComposite } from "../../BUILTIN_COMPONENTs/material/surface_composite";
import { SURFACE_DITHER_STYLE } from "../../BUILTIN_COMPONENTs/material/surface_dither";
import { SIDEBAR_GLASS_FILTER } from "../../CONTAINERs/config/theme_semantic";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";

import Button from "../../BUILTIN_COMPONENTs/input/button";
import { Input } from "../../BUILTIN_COMPONENTs/input/input";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { titleBarTrail } from "../../BUILTIN_COMPONENTs/electron/title_bar_trail";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import {
  ConfirmDeleteModal,
  ContextMenu,
  RenameRow,
} from "./side_menu_components";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import useWindowFullscreen from "../../BUILTIN_COMPONENTs/mini_react/use_window_fullscreen";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import SuspenseFallback from "../../BUILTIN_COMPONENTs/suspense/suspense_fallback";
import PanelResizeHandle, {
  RESIZE_HANDLE_WIDTH as PANEL_RESIZE_HANDLE_WIDTH,
  PILL_WIDTH as PANEL_RESIZE_PILL_WIDTH,
} from "../../BUILTIN_COMPONENTs/panel/panel_resize_handle";
import SideMenuBreadcrumb from "./side_menu_breadcrumb";
import { SCROLLBAR_THICKNESS } from "../../BUILTIN_COMPONENTs/class/scrollable";
import SideMenuTeamsPane, { buildTeamsContextMenuItems } from "./side_menu_teams_pane";
import {
  SIDE_MENU_ROW_RADIUS,
  sideMenuNavButtonStyle,
} from "./side_menu_metrics";
import useAgentAccounts from "../rooms/use_agent_accounts";
import {
  SIDE_MENU_WIDTH,
  clampSideMenuWidth,
  sideMenuWidthCss,
  writeSideMenuWidthVar,
} from "../../SERVICEs/side_menu_width";
import {
  closeRoom,
  createRoom,
  deleteRoom,
  openAgent,
  openRoom,
  refreshRooms,
  renameRoom,
  requestAddAgent,
  roomsClient,
  setRoomRead,
  useRoomsState,
} from "../../SERVICEs/rooms_store";
import {
  buildRoomContextMenuItems,
  buildRoomExplorer,
  roomNodeId,
} from "./side_menu_rooms";
import SideMenuMessageResults from "./side_menu_message_results";
import { requestMessageFocus } from "../../SERVICEs/message_focus";

/* The side menu's resize handle owns its right-hand 12px strip, its pill
   centred in it. The pane's overlay thumb runs between the rows and that
   pill, with the same gap on both sides: pill to thumb, and thumb to the
   rows' highlight (an Explorer row's wash stops 3px short of its box). The
   search bar shares the pane's content edges. */
const PANE_SCROLLBAR_GAP = 6;
const EXPLORER_ROW_WASH_INSET = 3;
const PILL_LEFT_FROM_EDGE = (PANEL_RESIZE_HANDLE_WIDTH + PANEL_RESIZE_PILL_WIDTH) / 2;
const PANE_SCROLLBAR_WALL = PILL_LEFT_FROM_EDGE + PANE_SCROLLBAR_GAP;
const PANE_PADDING_X = 12;
const PANE_PADDING_RIGHT =
  PANE_SCROLLBAR_WALL +
  SCROLLBAR_THICKNESS +
  PANE_SCROLLBAR_GAP -
  EXPLORER_ROW_WASH_INSET;

/* eslint-disable import/first -- dynamic import() inside lazy() is not a static import */
const SettingsModal = lazy(() =>
  import("../settings/settings_modal").then((m) => ({ default: m.SettingsModal })),
);
/* eslint-enable import/first */

/* OpenBridge's side menu: the rooms and the agents seated in them, the
   room or agent that is open, and Settings. Everything is Teams, so there
   is no mode to switch: Home is the room list. */
const SideMenu = () => {
  const {
    theme,
    onFragment,
    setOnFragment,
    onThemeMode,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    setSideMenuWidth,
    sideMenuResizing = false,
    setSideMenuResizing,
  } = useContext(ConfigContext);
  const resizeStartWidthRef = useRef(sideMenuWidth);
  const resizeWidthRef = useRef(sideMenuWidth);
  const resizeFrameRef = useRef(0);
  useEffect(() => () => {
    if (resizeFrameRef.current) cancelAnimationFrame(resizeFrameRef.current);
  }, []);
  const isFullScreen = useWindowFullscreen();
  const { t } = useTranslation();
  const isDark = onThemeMode === "dark_mode";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lazyMountedRef = useRef({});
  if (settingsOpen) lazyMountedRef.current.settings = true;

  const [relativeNow, setRelativeNow] = useState(() => Date.now());
  const [contextMenu, setContextMenu] = useState({ visible: false, x: 0, y: 0, node: null });
  const [confirmDelete, setConfirmDelete] = useState({ open: false, node: null });
  const [teamsQuery, setTeamsQuery] = useState("");
  const activeQuery = teamsQuery;
  const setActiveQuery = setTeamsQuery;

  const roomsState = useRoomsState();
  const activeRoomId = roomsState.activeRoomId;
  const activeRoom = activeRoomId
    ? roomsState.rooms.find((room) => room.room_id === activeRoomId) || null
    : null;
  const teamsAccounts = useAgentAccounts(roomsState.available);
  const reloadTeamsAccounts = teamsAccounts.reload;
  const teamsAgent = roomsState.activeAgentId
    ? teamsAccounts.agents.find((agent) => agent.agent_id === roomsState.activeAgentId) || null
    : null;
  const [roomRenaming, setRoomRenaming] = useState({ nodeId: null, value: "" });
  useEffect(() => {
    refreshRooms();
    /* Agents post while the app is open; the list's order and ages follow
       without a push channel. */
    const timer = window.setInterval(() => refreshRooms(), 10 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const platform = usePresentationPlatform();
  const isDarwin = platform === "darwin";
  const reserveDarwinTrafficLights = isDarwin && !isFullScreen;
  const sidebarFallback = isDark ? "#050505" : "#e5e6ea";
  const sideMenuBackgroundColor = `var(--ob-sidebar-glass, ${sidebarFallback})`;
  const sidebarFilter = SIDEBAR_GLASS_FILTER;
  const surface = useSurfaceComposite({
    backgroundColor: sideMenuBackgroundColor,
    backdropFilter: sidebarFilter,
    enabled: true,
  });

  useEffect(() => {
    const timer = window.setInterval(() => setRelativeNow(Date.now()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const closeContextMenu = useCallback(
    () => setContextMenu((c) => ({ ...c, visible: false })),
    [],
  );

  const handleContextMenu = useCallback((storeNode, event) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ visible: true, x: event.clientX, y: event.clientY, node: storeNode });
  }, []);

  /* A right-click on the pane's empty space, or the + by Rooms, opens the
     menu of what Teams can make. */
  const handleTeamsBackgroundContextMenu = useCallback((event) => {
    event.preventDefault();
    setContextMenu({ visible: true, x: event.clientX, y: event.clientY, node: null });
  }, []);

  const handleTeamsNewMenu = useCallback((event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({ visible: true, x: rect.left, y: rect.bottom + 4, node: null });
  }, []);

  const handleNewRoom = useCallback(async () => {
    closeContextMenu();
    try {
      const created = await createRoom({ name: t("rooms.default_name") });
      const roomId = created?.room?.room_id;
      if (roomId) {
        setRoomRenaming({ nodeId: roomNodeId(roomId), value: created.room.name });
      }
    } catch (error) {
      console.error("[side-menu] could not create a chat room:", error);
    }
  }, [closeContextMenu, t]);

  const handleAddAgent = useCallback(async () => {
    closeContextMenu();
    try {
      await requestAddAgent({ newRoomName: t("rooms.default_name") });
    } catch (error) {
      console.error("[side-menu] could not open Add agent:", error);
    }
  }, [closeContextMenu, t]);

  const handleStartRoomRename = useCallback(
    (node) => {
      closeContextMenu();
      if (node?.id) setRoomRenaming({ nodeId: node.id, value: node.label || "" });
    },
    [closeContextMenu],
  );

  const roomExplorer = useMemo(
    () =>
      buildRoomExplorer({
        rooms: roomsState.rooms,
        memberPreviews: roomsState.memberPreviews,
        /* The room on screen counts nothing new (it is being read),
           unless it was marked unread by hand. */
        readingRoomId: roomsState.activeRoomId,
        markedUnread: roomsState.markedUnread,
        query: teamsQuery,
        relativeNow,
        handlers: {
          onSelect: openRoom,
          onContextMenu: handleContextMenu,
          onStartRename: handleStartRoomRename,
        },
      }),
    [
      roomsState.rooms,
      roomsState.memberPreviews,
      roomsState.activeRoomId,
      roomsState.markedUnread,
      teamsQuery,
      relativeNow,
      handleContextMenu,
      handleStartRoomRename,
    ],
  );

  const roomExplorerData = useMemo(() => {
    if (!roomRenaming.nodeId || !roomExplorer.data[roomRenaming.nodeId]) {
      return roomExplorer.data;
    }
    const target = roomExplorer.data[roomRenaming.nodeId];
    const finish = async (value) => {
      setRoomRenaming({ nodeId: null, value: "" });
      const name = String(value ?? "").trim();
      if (name && name !== target.label) {
        try {
          await renameRoom(target.roomId, name);
        } catch (error) {
          console.error("[side-menu] could not rename the chat room:", error);
        }
      }
    };
    return {
      ...roomExplorer.data,
      [roomRenaming.nodeId]: {
        ...target,
        component: ({ node }) => (
          <RenameRow
            node={node}
            initialValue={roomRenaming.value}
            onConfirm={finish}
            onCancel={() => setRoomRenaming({ nodeId: null, value: "" })}
            isDark={isDark}
          />
        ),
      },
    };
  }, [roomExplorer.data, roomRenaming, isDark]);

  const contextMenuItems = useMemo(
    () =>
      contextMenu.node?.entity === "agent" || !contextMenu.node
        ? buildTeamsContextMenuItems({
            node: contextMenu.node,
            roomsAvailable: roomsState.available,
            activeRoom,
            onNewRoom: handleNewRoom,
            onAddAgent: handleAddAgent,
            onOpenAgent: (node) => {
              closeContextMenu();
              openAgent(node.agentId);
            },
            onEditAgent: (node, field) => {
              closeContextMenu();
              openAgent(node.agentId, { edit: field });
            },
            onAddAgentToRoom: (node, room) => {
              closeContextMenu();
              roomsClient
                .addAgentToRoom(room.room_id, node.agentId)
                .then(() => reloadTeamsAccounts())
                .catch((error) =>
                  console.error("[side-menu] could not add the agent to the room:", error),
                );
            },
            t,
          })
        : contextMenu.node?.entity === "room"
        ? buildRoomContextMenuItems({
            node: contextMenu.node,
            onOpen: (node) => {
              closeContextMenu();
              openRoom(node.roomId);
            },
            onRename: handleStartRoomRename,
            /* Has unread → Mark as Read; otherwise Mark as Unread. */
            hasUnread:
              (roomsState.rooms.find((room) => room.room_id === contextMenu.node.roomId)
                ?.unread_count || 0) > 0,
            onToggleRead: (node, read) => {
              closeContextMenu();
              setRoomRead(node.roomId, read).catch((error) =>
                console.error("[side-menu] could not change the room's read state:", error),
              );
            },
            onDelete: (node) => {
              closeContextMenu();
              setConfirmDelete({ open: true, node });
            },
            t,
          })
        : [],
    [
      contextMenu.node,
      closeContextMenu,
      handleStartRoomRename,
      roomsState.available,
      roomsState.rooms,
      activeRoom,
      handleNewRoom,
      handleAddAgent,
      reloadTeamsAccounts,
      t,
    ],
  );


  /* Message search (#592): what a hit says about where it is, and picking
     it opens that room at the message. A hit whose room is gone says null
     and is left out. */
  const roomsByIdRef = useRef(null);
  roomsByIdRef.current = new Map(roomsState.rooms.map((room) => [room.room_id, room]));
  const describeRoomHit = useCallback(
    (hit) => {
      const room = roomsByIdRef.current.get(hit.room_id);
      if (!room) return null;
      const sender =
        hit.sender_member_id && hit.sender_member_id === room.owner_member_id
          ? t("rooms.quote.you")
          : hit.sender_name;
      return sender ? `${room.name} · ${sender}` : room.name;
    },
    [t],
  );
  const handlePickRoomHit = useCallback((hit) => {
    requestMessageFocus({
      scope: "room",
      roomId: hit.room_id,
      seq: hit.seq,
      threadRoot: hit.thread_root,
    });
    openRoom(hit.room_id);
  }, []);

  const trail = titleBarTrail(reserveDarwinTrafficLights, !!activeRoom);
  /* Where the side menu is, and the way home: Chat Rooms, then the open
     room or agent by name. In the sidebar while it is open, in the title
     bar while it is collapsed. */
  const breadcrumb = (
    <SideMenuBreadcrumb
      isDark={isDark}
      crumbs={[
        {
          key: "teams",
          icon: "home_door",
          label: t("side_menu.teams"),
          onClick: activeRoom || teamsAgent ? closeRoom : undefined,
        },
        ...(activeRoom
          ? [{ key: "room", icon: "chat_room", label: activeRoom.name || t("rooms.default_name"), showLabel: true }]
          : teamsAgent
            ? [{ key: "agent", icon: "user", label: teamsAgent.display_name || "", showLabel: true }]
            : []),
      ]}
    />
  );

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: Z.APP_CHROME_TOP, pointerEvents: "none" }}>
      <Button
        prefix_icon={onFragment === "main" ? "side_menu_left" : "side_menu_close"}
        ariaLabel={onFragment === "main" ? "Open sidebar" : "Close sidebar"}
        style={{
          position: "absolute",
          top: 25,
          transform: "translate(-50%, -50%)",
          left: trail.toggleLeft,
          fontSize: 14,
          marginLeft: 12,
          color: onFragment === "main" ? `var(--ob-text, ${theme?.color || "rgba(255, 255, 255, 0.92)"})` : undefined,
          WebkitAppRegion: "no-drag",
          pointerEvents: "auto",
          zIndex: Z.CONTENT_RAISED,
        }}
        onClick={() => setOnFragment(onFragment === "main" ? "side_menu" : "main")}
      />
      {/* Keep just one navigation landmark. Its buttons take clicks, leaving
          the unused title-bar space draggable and the member chip clear. */}
      {onFragment === "main" && (
        <div
          data-placement="title-bar"
          style={{
            position: "absolute",
            top: TOP_BAR_HEIGHT / 2,
            transform: "translateY(-50%)",
            left: trail.left,
            width: trail.width,
            maxWidth: `calc(100% - ${trail.left + 180}px)`,
            zIndex: Z.CONTENT_RAISED,
          }}
        >
          {breadcrumb}
        </div>
      )}
    <div
      style={{
        transition: sideMenuResizing ? "none" : "width 0.3s ease",
        position: "absolute",
        top: 0,
        left: 0,
        bottom: 0,
        width: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        backgroundColor: sideMenuBackgroundColor,
        "--ob-explorer-selection": "var(--ob-sidebar-selection, var(--ob-accent-tint))",
        "--ob-explorer-selection-text": "var(--ob-sidebar-selection-text, var(--ob-text))",
        backdropFilter: sidebarFilter,
        WebkitBackdropFilter: sidebarFilter,
        ...SURFACE_DITHER_STYLE,
        ...surface.style,
        display: "flex",
        pointerEvents: "auto",
        flexDirection: "column",
        overflow: "hidden",
        /* The outer shell owns APP_CHROME_TOP; this clipped pane stays below
           the persistent toggle within that same stacking context. */
      }}
    >
      {surface.definition}


      {onFragment === "side_menu" && (
        <div data-placement="sidebar" style={{ position: "absolute", top: 47, left: PANE_PADDING_X, right: PANE_PADDING_X }}>
          {breadcrumb}
        </div>
      )}

      {/* The search field stays put like the breadcrumb above it; only what
          is under it slides. It searches whichever pane is showing, and
          each pane keeps its own query. */}
      <label
        data-testid="side-menu-search"
        /* Same edges as the pane's rows below it (#484): its right edge
           stops where theirs do, clear of the scrollbar's column. */
        style={{
          position: "absolute",
          top: 86,
          left: PANE_PADDING_X,
          right: PANE_PADDING_RIGHT,
          display: "block",
          "--ob-overlay-hover": "var(--ob-sidebar-search, var(--ob-surface))",
          "--ob-overlay-active": "color-mix(in srgb, var(--ob-overlay-hover), var(--ob-accent) 12%)",
          "--ob-text-faint": "var(--ob-text-muted)",
        }}
      >
        <Input
          prefix_icon="search"
          always_filled
          no_separator
          value={activeQuery}
          set_value={setActiveQuery}
          placeholder={t("side_menu.search")}
          postfix_component={
            activeQuery ? (
              <div
                style={{
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveQuery("");
                }}
              >
                <Icon
                  src="delete_input"
                  style={{ width: 18, height: 18 }}
                  color={theme?.color || (isDark ? "#CCC" : "#444")}
                />
              </div>
            ) : undefined
          }
          style={{
            fontSize: 13.5,
            height: 36,
            width: "100%",
            boxSizing: "border-box",
            borderRadius: SIDE_MENU_ROW_RADIUS,
            WebkitAppRegion: "no-drag",
            color: "var(--ob-text)",
            boxShadow: "none",
          }}
        />
      </label>

      <div
        data-testid="side-menu-panes"
        style={{
          position: "absolute",
          top: 130,
          left: 0,
          right: 0,
          bottom: 58,
          overflow: "hidden",
        }}
      >
        {/* One strip that scrolls as a whole: section titles and lists move
            together, and the last list grows into the space under it. */}
        <div
          data-testid="side-menu-teams-scroll"
          onContextMenu={handleTeamsBackgroundContextMenu}
          className="scrollable"
          data-sb-wall={PANE_SCROLLBAR_WALL}
          style={{
            height: "100%",
            boxSizing: "border-box",
            paddingLeft: PANE_PADDING_X,
            paddingRight: PANE_PADDING_RIGHT,
            overflowX: "hidden",
            overflowY: "auto",
          }}
        >
        <SideMenuTeamsPane
          theme={theme}
          isDark={isDark}
          t={t}
          query={teamsQuery}
          roomsAvailable={roomsState.available}
          roomData={roomExplorerData}
          roomRoot={roomExplorer.root}
          activeRoomNodeId={activeRoomId ? roomNodeId(activeRoomId) : null}
          activeAgentId={roomsState.activeAgentId}
          agents={teamsAccounts.agents}
          contextMenuNodeId={contextMenu.visible ? contextMenu.node?.id : undefined}
          onNewMenu={handleTeamsNewMenu}
          onAgentContextMenu={handleContextMenu}
          messageResults={
            roomsState.available ? (
              <SideMenuMessageResults
                theme={theme}
                isDark={isDark}
                t={t}
                kind="room"
                query={teamsQuery}
                describeHit={describeRoomHit}
                onPick={handlePickRoomHit}
                relativeNow={relativeNow}
              />
            ) : null
          }
        />
        </div>
      </div>

      {typeof setSideMenuWidth === "function" && (
        <PanelResizeHandle
          testId="side-menu-resize-handle"
          pillTestId="side-menu-resize-pill"
          isDark={isDark}
          visible={onFragment === "side_menu"}
          style={{ top: 0, bottom: 0, right: 0 }}
          onDragStart={() => {
            resizeStartWidthRef.current = sideMenuWidth;
            resizeWidthRef.current = sideMenuWidth;
            if (typeof setSideMenuResizing === "function") {
              setSideMenuResizing(true);
            }
          }}
          onDrag={(dx) => {
            /* No render per move: the CSS variable carries the width, at
               most once a frame. */
            resizeWidthRef.current = clampSideMenuWidth(
              resizeStartWidthRef.current + dx,
            );
            if (resizeFrameRef.current) return;
            resizeFrameRef.current = requestAnimationFrame(() => {
              resizeFrameRef.current = 0;
              writeSideMenuWidthVar(resizeWidthRef.current);
            });
          }}
          onDragEnd={() => {
            if (resizeFrameRef.current) {
              cancelAnimationFrame(resizeFrameRef.current);
              resizeFrameRef.current = 0;
            }
            writeSideMenuWidthVar(resizeWidthRef.current);
            if (typeof setSideMenuWidth === "function") {
              setSideMenuWidth(resizeWidthRef.current);
            }
            if (typeof setSideMenuResizing === "function") {
              setSideMenuResizing(false);
            }
          }}
        />
      )}

      <Button
        prefix_icon="settings"
        label={t("side_menu.settings")}
        style={{
          ...sideMenuNavButtonStyle,
          width: undefined,
          position: "absolute",
          bottom: 12,
          left: 12,
          marginBottom: 0,
        }}
        onClick={() => setSettingsOpen(true)}
      />

      <Suspense fallback={<SuspenseFallback fullscreen />}>
        {lazyMountedRef.current.settings && (
          <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        )}
      </Suspense>

      <ContextMenu
        visible={contextMenu.visible}
        x={contextMenu.x}
        y={contextMenu.y}
        items={contextMenuItems}
        onClose={closeContextMenu}
        isDark={isDark}
      />

      <ConfirmDeleteModal
        open={confirmDelete.open}
        onClose={() => setConfirmDelete({ open: false, node: null })}
        onConfirm={() => {
          const node = confirmDelete.node;
          setConfirmDelete({ open: false, node: null });
          if (node?.entity !== "room") return;
          deleteRoom(node.roomId).catch((error) =>
            console.error("[side-menu] could not delete the chat room:", error),
          );
        }}
        label={confirmDelete.node?.label || ""}
        isDark={isDark}
      />
    </div>
    </div>
  );
};

export default SideMenu;
