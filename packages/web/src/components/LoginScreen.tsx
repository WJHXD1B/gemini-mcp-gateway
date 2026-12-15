import { useState, type FormEvent } from "react";
import { ArrowRight, Languages, Lock, Moon, Sun } from "lucide-react";
import { api } from "../api.js";
import { useI18n } from "../i18n.js";
import { useTheme } from "../theme.js";
import { BrandLogo } from "./BrandLogo.js";

interface LoginScreenProps {
  passwordConfigured: boolean;
  onAuthenticated: () => void;
}

export function LoginScreen({ passwordConfigured, onAuthenticated }: LoginScreenProps) {
  const { lang, toggleLang, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api.login(password);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col items-center justify-center px-4 relative">
      {/* Top-right Lang & Theme toggles */}
      <div className="absolute top-4 right-4 flex items-center gap-2">
        <button
          type="button"
          onClick={toggleLang}
          title={t.switchLang}
          className="h-8 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{lang === "zh" ? "EN" : "中"}</span>
        </button>
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
          className="h-8 w-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center justify-center cursor-pointer"
        >
          {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>
      </div>

      <div className="w-full max-w-[380px]">
        <div className="flex items-center gap-2.5 mb-8 justify-center">
          <BrandLogo className="w-6 h-6 text-[var(--text-heading)]" />
          <span className="text-[15px] font-semibold tracking-tight text-[var(--text-heading)]">
            {t.brandTitle}
          </span>
        </div>

        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 shadow-sm dark:shadow-2xl">
          <div className="mb-5">
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-heading)]">
              {t.loginTitle}
            </h1>
            <p className="text-[13px] text-[var(--text-muted)] mt-1">
              {t.loginSubtitle}
            </p>
          </div>

          {!passwordConfigured && (
            <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-700 dark:text-amber-300">
              {t.loginNotConfigured}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-password"
                className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t.adminPasswordLabel}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-password"
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full h-10 pl-9 pr-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)] transition-colors"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-400">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !password}
              className="w-full h-10 rounded-md bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] text-[13px] font-medium flex items-center justify-center gap-2 hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {loading ? t.loginVerifying : t.loginContinue}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>

        <p className="text-center text-[12px] text-[var(--text-faint)] mt-6">
          {t.loginFooter}
        </p>
      </div>
    </div>
  );
}
