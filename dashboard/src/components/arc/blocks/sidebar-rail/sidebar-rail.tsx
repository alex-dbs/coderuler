"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { AnimatePresence, LayoutGroup, motion, useMotionValue, useReducedMotion, useTransform, type Transition } from "motion/react";
import Image from "next/image";
import { FolderGit2, Home, ListChecks, X, type LucideIcon } from "lucide-react";
import coderulerIcon from "./coderuler-icon.webp";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Appearance } from "../../../dashboard/appearance";
import { Breadcrumb } from "../../breadcrumb/breadcrumb";
import { ArcProvider } from "../../lib/arc-provider";
import { Tooltip } from "../../tooltip/tooltip";
import { motionTokens } from "../../lib/motion-tokens";
import styles from "./sidebar-rail.module.css";

const FULL = 240;
const RAIL = 64;
/** Below this shell width the sidebar leaves the layout and opens as a sheet. Matches the container query in the CSS. */
const COMPACT = 480;
/** Below this shell width the opened sidebar floats over the page from the rail instead of squeezing it, the way a tablet drawer does. */
const FLOAT = 640;
/** Below this shell width the sidebar starts as the icon rail, so the page keeps room to read. It can still be opened. */
const ROOMY = 760;
/** How long a picked row's highlight gets to land before a floating panel or sheet slides away. */
const SETTLE_MS = 200;

type Entry = { href: string; label: string; icon: LucideIcon };

const entries: Entry[] = [
  { href: "/", label: "Home", icon: Home },
  { href: "/rules", label: "Rules", icon: ListChecks },
  { href: "/repositories", label: "Repositories", icon: FolderGit2 },
];

const curve = (points: readonly number[]) => [...points] as [number, number, number, number];
const instant: Transition = { duration: 0 };

/** Labels leave quickly so they are gone a beat before the rail settles, and return a beat after the width starts opening. */
function labelTiming(collapsed: boolean, reduce: boolean): Transition {
  if (reduce) return instant;
  return collapsed ? { duration: motionTokens.duration.fast, ease: curve(motionTokens.ease.standard) } : { duration: motionTokens.duration.standard, delay: .1, ease: curve(motionTokens.ease.enter) };
}


function RailTip({ enabled, label, children }: { enabled: boolean; label: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  // Closing the rail while a tip is open should not leave it armed for the next collapse.
  if (!enabled && open) setOpen(false);
  return <TooltipPrimitive.Root open={enabled && open} onOpenChange={next => setOpen(next && enabled)}>
    <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content className={styles.tip} side="right" sideOffset={14} collisionPadding={8}>{label}</TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>;
}

type RowProps = { entry: Entry; current: boolean; collapsed: boolean; tips: boolean; reduce: boolean; onSelect: (event: MouseEvent<HTMLAnchorElement>) => void };

function NavRow({ entry, current, collapsed, tips, reduce, onSelect }: RowProps) {
  const Icon = entry.icon;
  return <RailTip enabled={tips} label={entry.label}>
    <Link href={entry.href} className={[styles.item, current ? styles.lit : ""].join(" ")} aria-current={current ? "page" : undefined} onClick={onSelect}>
      {current && <span className={styles.highlight} style={{ borderRadius: 8 }} />}
      <Icon className={styles.icon} size={16} strokeWidth={1.75} aria-hidden="true" />
      <motion.span className={styles.label} initial={false} animate={{ opacity: collapsed ? 0 : 1, x: collapsed ? -6 : 0 }} transition={labelTiming(collapsed, reduce)}>{entry.label}</motion.span>
    </Link>
  </RailTip>;
}

type NavProps = { variant: "side" | "sheet"; collapsed: boolean; active?: string; reduce: boolean; onSelect: (event: MouseEvent<HTMLAnchorElement>) => void };

function Navigation({ variant, collapsed, active, reduce, onSelect }: NavProps) {
  return <motion.nav className={styles.nav} aria-label="Main navigation" layoutScroll>
    <ul className={styles.list} role="list">
      {entries.map(entry => <li key={entry.href}><NavRow entry={entry} current={active === entry.href} collapsed={collapsed} tips={variant === "side" && collapsed} reduce={reduce} onSelect={onSelect} /></li>)}
    </ul>
  </motion.nav>;
}

function Brand({ collapsed, reduce }: { collapsed: boolean; reduce: boolean }) {
  return <div className={styles.brand}>
    <span className={styles.mark} aria-hidden="true"><Image className={styles.markImage} src={coderulerIcon} alt="" width={28} height={28} /></span>
    <motion.span className={styles.stack} initial={false} animate={{ opacity: collapsed ? 0 : 1, x: collapsed ? -6 : 0 }} transition={labelTiming(collapsed, reduce)}><strong>CodeRuler</strong></motion.span>
  </div>;
}


/** The divider in the panel icon slides with the sidebar, so the control shows what it is about to do. */
function PanelGlyph({ collapsed, reduce }: { collapsed: boolean; reduce: boolean }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <rect x="2.75" y="3.75" width="14.5" height="12.5" rx="3.5" />
    <motion.path d="M8.25 4.25v11.5" initial={false} animate={{ x: collapsed ? -2.5 : 0 }} transition={reduce ? instant : motionTokens.spring.smooth} />
  </svg>;
}

export function SidebarRail({ children }: { children: ReactNode }) {
  const baseId = useId();
  const prefersReduced = !!useReducedMotion();
  // The first measurement settles the layout before paint, so it never animates.
  const [settling, setSettling] = useState(true);
  const reduce = prefersReduced || settling;
  const [collapsed, setCollapsed] = useState(false);
  const [floating, setFloating] = useState(false);
  const pathname = usePathname();
  const activeEntry = entries.find((entry) => entry.href !== "/" && (pathname === entry.href || pathname.startsWith(`${entry.href}/`)));
  const breadcrumbs = [
    { label: "CodeRuler", href: "/" },
    ...(pathname === "/"
      ? [{ label: "Overview" }]
      : pathname.startsWith("/rules/")
        ? [{ label: "Rules", href: "/rules" }, { label: "Rule details" }]
        : pathname.startsWith("/repositories/")
          ? [{ label: "Repositories", href: "/repositories" }, { label: "Repository details" }]
          : [{ label: activeEntry?.label ?? "Dashboard" }]),
  ];
  const [sheetOpen, setSheetOpen] = useState(false);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState("");
  const sheet = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const dragging = useRef(false);
  const closeTimer = useRef(0);
  const sidebarId = `${baseId}-sidebar`;

  // The [ shortcut toggles the rail, or the sheet when the shell is narrow. It stays out of text fields and off-screen shells.
  useEffect(() => {
    if (!frame) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "[" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || !frame) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.closest('[role="dialog"], [role="menu"], [role="listbox"]'))) return;
      const box = frame.getBoundingClientRect();
      if (!box.width || box.bottom < 0 || box.top > window.innerHeight) return;
      event.preventDefault();
      if (frame.clientWidth < COMPACT) { setSheetOpen(!sheetOpen); return; }
      setCollapsed(!collapsed);
      setStatus(collapsed ? "Sidebar expanded" : "Sidebar collapsed");
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frame, collapsed, sheetOpen]);

  // A mid-width shell starts on the rail; crossing the threshold later folds or opens it once, and a sheet has no place in the wide layout.
  const roomy = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (!frame) return;
    const fit = () => {
      const width = frame.clientWidth;
      if (width >= COMPACT) setSheetOpen(false);
      const floats = width >= COMPACT && width < FLOAT;
      setFloating(floats);
      const next = width >= ROOMY;
      if (roomy.current !== next) { roomy.current = next; setCollapsed(!next); }
      // A panel left open while the shell narrows would cover the page, so it folds back to the rail.
      else if (floats) setCollapsed(true);
    };
    fit();
    const settle = requestAnimationFrame(() => setSettling(false));
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    return () => { observer.disconnect(); cancelAnimationFrame(settle); };
  }, [frame]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);


  function toggleRail() {
    setCollapsed(!collapsed);
    setStatus(collapsed ? "Sidebar expanded" : "Sidebar collapsed");
  }

  const overlaid = floating && !collapsed;

  function fold() {
    setCollapsed(true);
    setStatus("Sidebar collapsed");
  }

  function select(event: MouseEvent<HTMLAnchorElement>, fromSheet = false) {
    if (fromSheet && dragging.current) { event.preventDefault(); return; }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!fromSheet && !overlaid) return;
    // Let the highlight arrive before the sheet or the floating panel slides away.
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      if (fromSheet) setSheetOpen(false);
      else fold();
    }, reduce ? 0 : SETTLE_MS);
  }

  // The scrim follows the sheet, so a drag to dismiss lightens the page under the finger instead of waiting for release.
  const sheetX = useMotionValue<number | string>("-100%");
  const scrimOpacity = useTransform(sheetX, value => {
    const width = sheet.current?.offsetWidth || 288;
    const shift = typeof value === "number" ? value / width : value.endsWith("%") ? parseFloat(value) / 100 : parseFloat(value) / width;
    return Math.min(1, Math.max(0, 1 + (Number.isFinite(shift) ? shift : -1)));
  });


  return <ArcProvider link={Link}><LayoutGroup id={baseId}>
    <TooltipPrimitive.Provider delayDuration={250} skipDelayDuration={300}>
      <section ref={setFrame} className={styles.shell} aria-label="CodeRuler dashboard" onKeyDown={event => { if (event.key === "Escape" && overlaid && !event.defaultPrevented) { event.preventDefault(); fold(); } }}>
        {/* The slot holds the sidebar's place in the row. On a floating shell it keeps the rail's width and the panel opens over the page. */}
        <motion.div className={styles.slot} initial={false} animate={{ width: floating || collapsed ? RAIL : FULL }} transition={reduce ? instant : motionTokens.spring.smooth}>
          <motion.div id={sidebarId} className={styles.sidebar} initial={false} animate={{ width: collapsed ? RAIL : FULL }} transition={reduce ? instant : motionTokens.spring.smooth} data-collapsed={collapsed || undefined} data-floating={overlaid || undefined}>
            <Brand collapsed={collapsed} reduce={reduce} />
            <Navigation variant="side" collapsed={collapsed} active={activeEntry?.href} reduce={reduce} onSelect={event => select(event)} />
          </motion.div>
        </motion.div>
        <AnimatePresence>
          {overlaid && <motion.div key="float-scrim" className={`${styles.scrim} ${styles.floatScrim}`} aria-hidden="true" onClick={fold} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={reduce ? instant : { duration: motionTokens.duration.standard, ease: curve(motionTokens.ease.standard) }} />}
        </AnimatePresence>

        <div className={styles.main}>
          <header className={styles.topbar}>
            <Tooltip side="bottom" content={<span className={styles.shortcut}>{collapsed ? "Expand sidebar" : "Collapse sidebar"}<kbd>[</kbd></span>}>
              <button type="button" className={`${styles.iconButton} ${styles.railToggle}`} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} aria-controls={sidebarId} aria-keyshortcuts="[" onClick={toggleRail}><PanelGlyph collapsed={collapsed} reduce={reduce} /></button>
            </Tooltip>
            <button ref={menuButton} type="button" className={`${styles.iconButton} ${styles.menuButton}`} aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={sheetOpen} aria-keyshortcuts="[" onClick={() => setSheetOpen(true)}><PanelGlyph collapsed={false} reduce={reduce} /></button>
            <div className={styles.crumbs}><Breadcrumb items={breadcrumbs} /></div>
            <div className={styles.appearance}><Appearance /></div>
          </header>

          <main id="main-content" className={styles.content} tabIndex={-1}>{children}</main>
          <p className={styles.srOnly} role="status" aria-live="polite">{status}</p>
        </div>

        <Dialog.Root open={sheetOpen} onOpenChange={setSheetOpen}>
          <AnimatePresence>
            {sheetOpen && frame && <Dialog.Portal forceMount container={frame}>
              <Dialog.Overlay asChild forceMount><motion.div className={styles.scrim} style={{ opacity: scrimOpacity }} /></Dialog.Overlay>
              <Dialog.Content asChild forceMount aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); menuButton.current?.focus({ preventScroll: true }); }} onOpenAutoFocus={event => { const current = sheet.current?.querySelector<HTMLElement>("[aria-current='page']"); if (current && !current.closest("[inert]")) { event.preventDefault(); current.focus(); } }}>
                <motion.div ref={sheet} className={styles.sheet} style={{ x: sheetX }} initial={{ x: "-100%" }} animate={{ x: 0 }} exit={{ x: "-100%" }} transition={reduce ? instant : motionTokens.spring.smooth}
                  drag={prefersReduced ? false : "x"} dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: .9, right: .04 }} dragMomentum={false}
                  onDragStart={() => { dragging.current = true; sheet.current?.setAttribute("data-dragging", ""); }}
                  onDragEnd={(_, info) => { sheet.current?.removeAttribute("data-dragging"); window.setTimeout(() => { dragging.current = false; }, 0); if (info.offset.x < -72 || info.velocity.x < -480) setSheetOpen(false); }}>
                  <Dialog.Title className={styles.srOnly}>Navigation</Dialog.Title>
                  <div className={styles.sheetHead}>
                    <Brand collapsed={false} reduce={reduce} />
                    <Dialog.Close asChild><button type="button" className={styles.iconButton} aria-label="Close navigation"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button></Dialog.Close>
                  </div>
                  <Navigation variant="sheet" collapsed={false} active={activeEntry?.href} reduce={reduce} onSelect={event => select(event, true)} />
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>}
          </AnimatePresence>
        </Dialog.Root>
      </section>
    </TooltipPrimitive.Provider>
  </LayoutGroup></ArcProvider>;
}

export default SidebarRail;
