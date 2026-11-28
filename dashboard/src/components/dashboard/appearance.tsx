"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { ThemeSwitch } from "@/components/arc/theme-switch/theme-switch";
import styles from "./appearance.module.css";

export type ThemePreference = "system" | "light" | "dark";

const storageKey = "coderuler-dashboard-theme";
type ResolvedTheme = "light" | "dark";

function applyTheme(theme: ResolvedTheme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function Appearance() {
  // Wait for the pre-paint preference to be read before rendering the binary switch.
  const [preference, setPreference] = useState<ThemePreference | null>(null);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme | null>(null);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      let saved: ThemePreference = "system";
      try {
        const stored = window.localStorage.getItem(storageKey);
        if (stored === "light" || stored === "dark" || stored === "system") saved = stored;
      } catch {
        // Storage access is optional. System is the session default when it is blocked.
      }
      setPreference(saved);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (preference === null) return;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    let mounted = true;
    const synchronize = () => {
      if (!mounted) return;
      const theme = preference === "system" ? (system.matches ? "dark" : "light") : preference;
      applyTheme(theme);
      setResolvedTheme(theme);
    };
    queueMicrotask(synchronize);
    if (preference === "system") system.addEventListener("change", synchronize);
    return () => {
      mounted = false;
      system.removeEventListener("change", synchronize);
    };
  }, [preference]);

  function choosePreference(next: ThemePreference) {
    setPreference(next);
    try {
      window.localStorage.setItem(storageKey, next);
    } catch {
      // The selection still works for this session when persistence is unavailable.
    }
  }

  return (
    <div className={styles.controls}>
      {resolvedTheme === null ? (
        <span className={styles.placeholder} aria-hidden="true" />
      ) : (
        <>
          <ThemeSwitch
            theme={resolvedTheme}
            onThemeChange={next => choosePreference(next)}
            variant="rise"
            iconOnly
          />
          {preference !== null && preference !== "system" && (
            <Button
              type="button"
              size="md"
              variant="ghost"
              aria-label="Use system appearance"
              onClick={() => choosePreference("system")}
            >
              System
            </Button>
          )}
        </>
      )}
    </div>
  );
}
