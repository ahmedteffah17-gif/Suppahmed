import { create } from 'zustand';
import { db } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import type { LocaleCode, Role, StoreProfile, ThemeMode, User } from '../domain/types';
import type { AuthSession } from '../services/authService';

export type ModuleKey =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'inventory'
  | 'purchasing'
  | 'customers'
  | 'returns_promos'
  | 'finance'
  | 'analytics'
  | 'operations'
  | 'settings';

export interface CartLine {
  productId: string;
  qty: number;
  manualDiscountMinor: number;
}

export interface ThemePalette {
  mode: ThemeMode;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  backgroundColor: string;
}

export const DEFAULT_THEME_PALETTE: ThemePalette = {
  mode: 'light',
  primaryColor: '#0f766e',
  secondaryColor: '#0284c7',
  accentColor: '#d97706',
  backgroundColor: '#f8fafc',
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return `rgba(15, 118, 110, ${alpha})`;
  }
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function adjustHexBrightness(hex: string, delta: number): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return hex;
  const clamp = (n: number) => Math.max(0, Math.min(255, n));
  const r = clamp(parseInt(full.slice(0, 2), 16) + delta);
  const g = clamp(parseInt(full.slice(2, 4), 16) + delta);
  const b = clamp(parseInt(full.slice(4, 6), 16) + delta);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function resolveEffectiveDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

function extractPalette(store: StoreProfile | null, fallbackMode?: ThemeMode): ThemePalette {
  return {
    mode: fallbackMode || store?.themeMode || DEFAULT_THEME_PALETTE.mode,
    primaryColor: store?.primaryColor || store?.brandColor || DEFAULT_THEME_PALETTE.primaryColor,
    secondaryColor: store?.secondaryColor || DEFAULT_THEME_PALETTE.secondaryColor,
    accentColor: store?.accentColor || DEFAULT_THEME_PALETTE.accentColor,
    backgroundColor: store?.backgroundColor || DEFAULT_THEME_PALETTE.backgroundColor,
  };
}

let systemMediaListenerAttached = false;

export function applyDocumentThemeAndLang(
  locale: LocaleCode,
  palette: ThemePalette
) {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  html.lang = locale;
  html.dir = locale === 'ar' ? 'rtl' : 'ltr';

  const isDark = resolveEffectiveDark(palette.mode);
  if (isDark) {
    html.classList.add('dark');
  } else {
    html.classList.remove('dark');
  }

  const primary = palette.primaryColor || DEFAULT_THEME_PALETTE.primaryColor;
  const secondary = palette.secondaryColor || DEFAULT_THEME_PALETTE.secondaryColor;
  const accent = palette.accentColor || DEFAULT_THEME_PALETTE.accentColor;
  const bg = isDark ? '#020617' : palette.backgroundColor || DEFAULT_THEME_PALETTE.backgroundColor;

  html.style.setProperty('--theme-primary', primary);
  html.style.setProperty('--theme-primary-hover', adjustHexBrightness(primary, isDark ? 18 : -16));
  html.style.setProperty('--theme-primary-soft', hexToRgba(primary, isDark ? 0.22 : 0.12));
  html.style.setProperty('--theme-secondary', secondary);
  html.style.setProperty('--theme-secondary-soft', hexToRgba(secondary, isDark ? 0.22 : 0.12));
  html.style.setProperty('--theme-accent', accent);
  html.style.setProperty('--theme-accent-soft', hexToRgba(accent, isDark ? 0.22 : 0.12));
  html.style.setProperty('--theme-bg', bg);
  html.style.setProperty('--brand-accent', primary);
  html.style.setProperty('--brand-accent-hover', adjustHexBrightness(primary, 16));
}

interface AppState {
  initialized: boolean;
  locale: LocaleCode;
  theme: ThemeMode;
  resolvedDark: boolean;
  themePalette: ThemePalette;
  sidebarCollapsed: boolean;
  activeModule: ModuleKey;
  storeProfile: StoreProfile | null;
  session: AuthSession | null;
  isLocked: boolean;
  lastActivityAt: number;
  toast: { type: 'success' | 'error' | 'info'; message: string } | null;

  // POS Persistent Cart State
  posWarehouseId: string;
  posRegisterId: string;
  posCustomerId: string | undefined;
  posCart: CartLine[];
  posCartDiscountMinor: number;

  bootstrap: () => Promise<void>;
  refreshStoreProfile: () => Promise<void>;
  setLocale: (locale: LocaleCode) => void;
  setTheme: (theme: ThemeMode) => void;
  previewThemePalette: (partial: Partial<ThemePalette>) => void;
  resetThemeDefaults: () => void;
  toggleSidebar: () => void;
  setActiveModule: (mod: ModuleKey) => void;
  setSession: (session: AuthSession | null) => void;
  lockSession: () => void;
  touchActivity: () => void;
  showToast: (type: 'success' | 'error' | 'info', message: string) => void;
  clearToast: () => void;

  // POS Cart actions
  setPosWarehouseId: (id: string) => void;
  setPosRegisterId: (id: string) => void;
  setPosCustomerId: (id: string | undefined) => void;
  addToCart: (productId: string, qty?: number) => void;
  updateCartQty: (productId: string, qty: number) => void;
  updateCartLineDiscount: (productId: string, discountMinor: number) => void;
  removeFromCart: (productId: string) => void;
  setPosCartDiscountMinor: (minor: number) => void;
  clearCart: () => void;
  loadCart: (customerId: string | undefined, lines: CartLine[]) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  locale: 'ar',
  theme: 'light',
  resolvedDark: false,
  themePalette: { ...DEFAULT_THEME_PALETTE },
  sidebarCollapsed: false,
  activeModule: 'dashboard',
  storeProfile: null,
  session: null,
  isLocked: true,
  lastActivityAt: Date.now(),
  toast: null,

  posWarehouseId: 'wh_main',
  posRegisterId: 'reg_main',
  posCustomerId: undefined,
  posCart: [],
  posCartDiscountMinor: 0,

  bootstrap: async () => {
    await seedDatabaseIfEmpty(false);
    const store = (await db.stores.get('store_main')) || null;
    const savedLocale =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem('supermarket_os_locale') as LocaleCode | null)) ||
      store?.defaultLanguage ||
      'ar';
    const savedTheme =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem('supermarket_os_theme') as ThemeMode | null)) ||
      store?.themeMode ||
      'light';

    const palette = extractPalette(store, savedTheme);

    if (
      !systemMediaListenerAttached &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function'
    ) {
      systemMediaListenerAttached = true;
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', () => {
        const state = get();
        if (state.theme === 'system') {
          applyDocumentThemeAndLang(state.locale, state.themePalette);
          set({ resolvedDark: resolveEffectiveDark('system') });
        }
      });
    }

    // Only restore an existing authenticated session from sessionStorage; cold boots start locked
    let initialSession: AuthSession | null = null;
    const savedUserId =
      typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('supermarket_os_uid') : null;
    const targetUser: User | undefined = savedUserId
      ? await db.users.get(savedUserId)
      : undefined;
    if (targetUser && targetUser.isActive) {
      const role: Role | undefined = await db.roles.get(targetUser.roleId);
      if (role) {
        initialSession = { user: targetUser, role };
      }
    }

    applyDocumentThemeAndLang(savedLocale, palette);
    set({
      initialized: true,
      storeProfile: store,
      locale: savedLocale,
      theme: savedTheme,
      resolvedDark: resolveEffectiveDark(savedTheme),
      themePalette: palette,
      session: initialSession,
      isLocked: !initialSession,
    });
  },

  refreshStoreProfile: async () => {
    const store = (await db.stores.get('store_main')) || null;
    const { locale, theme } = get();
    const savedTheme =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem('supermarket_os_theme') as ThemeMode | null)) ||
      store?.themeMode ||
      theme;
    const palette = extractPalette(store, savedTheme);
    applyDocumentThemeAndLang(locale, palette);
    set({
      storeProfile: store,
      theme: savedTheme,
      resolvedDark: resolveEffectiveDark(savedTheme),
      themePalette: palette,
    });
  },

  setLocale: (locale) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('supermarket_os_locale', locale);
    }
    applyDocumentThemeAndLang(locale, get().themePalette);
    set({ locale });
  },

  setTheme: (theme) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('supermarket_os_theme', theme);
    }
    const nextPalette = { ...get().themePalette, mode: theme };
    applyDocumentThemeAndLang(get().locale, nextPalette);
    set({
      theme,
      resolvedDark: resolveEffectiveDark(theme),
      themePalette: nextPalette,
    });
  },

  previewThemePalette: (partial) => {
    const nextPalette: ThemePalette = { ...get().themePalette, ...partial };
    if (partial.mode && typeof localStorage !== 'undefined') {
      localStorage.setItem('supermarket_os_theme', partial.mode);
    }
    applyDocumentThemeAndLang(get().locale, nextPalette);
    set({
      theme: nextPalette.mode,
      resolvedDark: resolveEffectiveDark(nextPalette.mode),
      themePalette: nextPalette,
    });
  },

  resetThemeDefaults: () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('supermarket_os_theme', DEFAULT_THEME_PALETTE.mode);
    }
    applyDocumentThemeAndLang(get().locale, DEFAULT_THEME_PALETTE);
    set({
      theme: DEFAULT_THEME_PALETTE.mode,
      resolvedDark: resolveEffectiveDark(DEFAULT_THEME_PALETTE.mode),
      themePalette: { ...DEFAULT_THEME_PALETTE },
    });
  },

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setActiveModule: (activeModule) => set({ activeModule }),

  setSession: (session) => {
    if (typeof sessionStorage !== 'undefined') {
      if (session) sessionStorage.setItem('supermarket_os_uid', session.user.id);
      else sessionStorage.removeItem('supermarket_os_uid');
    }
    set({ session, isLocked: !session, lastActivityAt: Date.now() });
  },

  lockSession: () => set({ isLocked: true }),
  touchActivity: () => set({ lastActivityAt: Date.now() }),

  showToast: (type, message) => {
    set({ toast: { type, message } });
    setTimeout(() => {
      if (get().toast?.message === message) {
        set({ toast: null });
      }
    }, 4500);
  },
  clearToast: () => set({ toast: null }),

  setPosWarehouseId: (posWarehouseId) => set({ posWarehouseId }),
  setPosRegisterId: (posRegisterId) => set({ posRegisterId }),
  setPosCustomerId: (posCustomerId) => set({ posCustomerId }),

  addToCart: (productId, qty = 1) =>
    set((state) => {
      const existing = state.posCart.find((i) => i.productId === productId);
      if (existing) {
        return {
          posCart: state.posCart.map((i) =>
            i.productId === productId ? { ...i, qty: Number((i.qty + qty).toFixed(3)) } : i
          ),
        };
      }
      return {
        posCart: [...state.posCart, { productId, qty, manualDiscountMinor: 0 }],
      };
    }),

  updateCartQty: (productId, qty) =>
    set((state) => ({
      posCart:
        qty <= 0
          ? state.posCart.filter((i) => i.productId !== productId)
          : state.posCart.map((i) => (i.productId === productId ? { ...i, qty } : i)),
    })),

  updateCartLineDiscount: (productId, manualDiscountMinor) =>
    set((state) => ({
      posCart: state.posCart.map((i) =>
        i.productId === productId ? { ...i, manualDiscountMinor: Math.max(0, manualDiscountMinor) } : i
      ),
    })),

  removeFromCart: (productId) =>
    set((state) => ({ posCart: state.posCart.filter((i) => i.productId !== productId) })),

  setPosCartDiscountMinor: (posCartDiscountMinor) => set({ posCartDiscountMinor }),

  clearCart: () => set({ posCart: [], posCustomerId: undefined, posCartDiscountMinor: 0 }),

  loadCart: (posCustomerId, posCart) => set({ posCustomerId, posCart, posCartDiscountMinor: 0 }),
}));
