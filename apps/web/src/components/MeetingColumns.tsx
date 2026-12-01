import { useCallback, useEffect, useState, type JSX, type ReactNode } from 'react';
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  useGroupRef,
  usePanelRef,
  type Layout,
  type LayoutStorage,
} from 'react-resizable-panels';
import { Maximize2, Minimize2, PanelRightClose, PanelRightOpen } from 'lucide-react';

export type ColumnId = 'transcript' | 'notes' | 'copilot';

export interface Column {
  id: ColumnId;
  label: string;
  /** A count shown on the narrow-screen tab. */
  badge?: number;
  content: ReactNode;
}

/** Below this width three columns cannot each keep a readable 280 px, so they become tabs. */
export const TABS_BELOW = 1100;
const MIN_COLUMN = '280px';
const RAIL = '44px';
const LAYOUT_ID = 'clausetrace-meeting-layout-v1';
export const DEFAULT_LAYOUT: Layout = { transcript: 40, notes: 33, copilot: 27 };

/** The saved value must be a JSON object of finite numbers (a layout, or a keyed map of them). */
function validLayout(raw: string): boolean {
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    const finite = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
    return Object.values(v).every(
      (x) => finite(x) || (typeof x === 'object' && x !== null && !Array.isArray(x) && Object.values(x).every(finite)),
    );
  } catch {
    return false;
  }
}

/**
 * localStorage can be absent or throw (private windows, blocked site data), and a value
 * another version or a person wrote can be garbage; the panel library would throw on it
 * during render. Layout is a nicety, so anything doubtful is dropped.
 */
export const safeStorage: LayoutStorage = {
  getItem(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return null;
      if (validLayout(raw)) return raw;
      window.localStorage.removeItem(key);
      return null;
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // not remembered, still works
    }
  },
};

function isWide(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= TABS_BELOW;
}

function useWide(): boolean {
  const [wide, setWide] = useState(isWide);
  useEffect(() => {
    const onResize = (): void => setWide(isWide());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return wide;
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rounded-md p-1 text-fg-faint hover:bg-ink-chip hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-info"
    >
      {children}
    </button>
  );
}

/**
 * The meeting room's columns. Wide screens get drag-to-resize panes (arrow keys on a
 * focused handle too, double-click resets) whose sizes are remembered; narrow ones get
 * one pane at a time behind tabs. Any pane can be maximised, and the copilot folds into
 * a rail. Every pane stays mounted in every mode and is only hidden with CSS (index.css,
 * keyed on data-mode / data-shown), so a draft question, open sections and scroll
 * position survive switching tabs or widths.
 */
export function MeetingColumns({ columns }: { columns: Column[] }): JSX.Element {
  const wide = useWide();
  const [maximised, setMaximised] = useState<ColumnId | null>(null);
  const [tab, setTab] = useState<ColumnId>(columns[0]!.id);
  const [collapsed, setCollapsed] = useState(false);
  const groupRef = useGroupRef();
  const copilotRef = usePanelRef();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: LAYOUT_ID,
    storage: safeStorage,
    panelIds: columns.map((c) => c.id),
    // Hidden panes measure as zero; only a person's own drag should be remembered.
    onlySaveAfterUserInteractions: true,
  });

  const reset = useCallback(() => {
    groupRef.current?.setLayout(DEFAULT_LAYOUT);
    copilotRef.current?.expand();
  }, [groupRef, copilotRef]);

  const mode: 'cols' | 'tabs' | 'max' = !wide ? 'tabs' : maximised !== null ? 'max' : 'cols';
  const shown = mode === 'tabs' ? tab : maximised;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-mode={mode}
      {...(shown !== null ? { 'data-shown': shown } : {})}
    >
      {mode === 'tabs' && (
        <div role="tablist" aria-label="Meeting sections" className="m-3 mb-0 flex flex-none rounded-xl bg-ink-chip p-1">
          {columns.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={tab === c.id}
              onClick={() => setTab(c.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-info ${
                tab === c.id ? 'bg-ink-panel text-fg-bright shadow-sm' : 'text-fg-mid hover:text-fg'
              }`}
            >
              {c.label}
              {c.badge !== undefined && c.badge > 0 && (
                <span className="rounded-full bg-signal-info px-1.5 text-[10px] leading-4 text-ink">{c.badge}</span>
              )}
            </button>
          ))}
        </div>
      )}
      <Group
        orientation="horizontal"
        disabled={mode !== 'cols'}
        className="meeting-cols min-h-0 flex-1 p-3"
        defaultLayout={defaultLayout ?? DEFAULT_LAYOUT}
        onLayoutChanged={onLayoutChanged}
        groupRef={groupRef}
      >
        {columns.map((c, i) => {
          const isCopilot = c.id === 'copilot';
          const rail = isCopilot && collapsed && mode === 'cols';
          return (
            <FragmentWith
              key={c.id}
              handle={
                i > 0 ? (
                  <Separator
                    disableDoubleClick
                    onDoubleClick={reset}
                    aria-label="Resize columns (arrow keys; double-click to reset)"
                    className="group relative mx-0.5 flex w-2 flex-none cursor-col-resize items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-signal-info"
                  >
                    <span
                      aria-hidden="true"
                      className="h-10 w-1 rounded-full bg-edge-strong group-hover:bg-signal-info group-data-[separator=active]:bg-signal-info"
                    />
                  </Separator>
                ) : null
              }
            >
              <Panel
                id={c.id}
                minSize={MIN_COLUMN}
                defaultSize={`${DEFAULT_LAYOUT[c.id]}%`}
                {...(isCopilot
                  ? {
                      collapsible: true,
                      collapsedSize: RAIL,
                      panelRef: copilotRef,
                      onResize: () => setCollapsed(copilotRef.current?.isCollapsed() ?? false),
                    }
                  : {})}
              >
                {rail && (
                  <div className="flex h-full flex-col items-center gap-2 rounded-2xl border border-edge bg-ink-panel py-2">
                    <IconButton label="Expand Copilot" onClick={() => copilotRef.current?.expand()}>
                      <PanelRightOpen className="size-4" aria-hidden="true" />
                    </IconButton>
                    <span className="text-[11px] font-semibold text-fg-mid [writing-mode:vertical-rl]">
                      {c.label}
                      {c.badge ? ` · ${c.badge}` : ''}
                    </span>
                  </div>
                )}
                {/* Hidden, never unmounted, while the copilot is a rail. */}
                <div className={`h-full min-h-0 flex-col ${rail ? 'hidden' : 'flex'}`}>
                  {mode !== 'tabs' && (
                    <div className="flex flex-none items-center justify-between px-1 pb-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">{c.label}</span>
                      <span className="flex items-center gap-0.5">
                        {mode === 'max' ? (
                          <IconButton label={`Restore ${c.label}`} onClick={() => setMaximised(null)}>
                            <Minimize2 className="size-3.5" aria-hidden="true" />
                          </IconButton>
                        ) : (
                          <IconButton label={`Maximise ${c.label}`} onClick={() => setMaximised(c.id)}>
                            <Maximize2 className="size-3.5" aria-hidden="true" />
                          </IconButton>
                        )}
                        {isCopilot && mode === 'cols' && (
                          <IconButton label="Collapse Copilot" onClick={() => copilotRef.current?.collapse()}>
                            <PanelRightClose className="size-3.5" aria-hidden="true" />
                          </IconButton>
                        )}
                      </span>
                    </div>
                  )}
                  <div
                    {...(mode === 'tabs' ? { role: 'tabpanel', 'aria-label': c.label } : {})}
                    className="flex min-h-0 flex-1 flex-col"
                  >
                    {c.content}
                  </div>
                </div>
              </Panel>
            </FragmentWith>
          );
        })}
      </Group>
    </div>
  );
}

function FragmentWith({ handle, children }: { handle: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <>
      {handle}
      {children}
    </>
  );
}
