import React from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';
import type { LocaleCode } from '../../domain/types';

interface ModuleErrorBoundaryProps {
  locale: LocaleCode;
  moduleKey: string;
  onReturnDashboard: () => void;
  children: React.ReactNode;
}

interface ModuleErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ModuleErrorBoundary extends React.Component<ModuleErrorBoundaryProps, ModuleErrorBoundaryState> {
  constructor(props: ModuleErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ModuleErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidUpdate(prevProps: ModuleErrorBoundaryProps) {
    if (prevProps.moduleKey !== this.props.moduleKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { locale, onReturnDashboard } = this.props;
    const title =
      locale === 'ar'
        ? 'تعذر عرض هذه الوحدة مؤقتاً'
        : locale === 'fr'
          ? 'Impossible d’afficher ce module'
          : 'Unable to render this module';
    const subtitle =
      locale === 'ar'
        ? 'تم عزل الخطأ لحماية باقي النظام وبياناتك محفوظة بالكامل.'
        : locale === 'fr'
          ? 'L’erreur a été isolée pour protéger le reste du système et vos données.'
          : 'The error was isolated safely and your local business data remains intact.';
    const retryLabel =
      locale === 'ar' ? 'إعادة المحاولة' : locale === 'fr' ? 'Réessayer' : 'Retry';
    const dashboardLabel =
      locale === 'ar' ? 'العودة للوحة القيادة' : locale === 'fr' ? 'Tableau de bord' : 'Back to Dashboard';

    return (
      <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-2xl p-6 max-w-xl mx-auto my-8 shadow-sm space-y-4 text-center">
        <div className="w-12 h-12 mx-auto rounded-xl bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">{title}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>
        {this.state.errorMessage && (
          <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 py-2 text-[11px] font-mono-tabular text-red-600 dark:text-red-400 break-words">
            {this.state.errorMessage}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-4 py-2 text-xs font-semibold text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{retryLabel}</span>
          </button>
          <button
            type="button"
            onClick={onReturnDashboard}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            <Home className="w-3.5 h-3.5" />
            <span>{dashboardLabel}</span>
          </button>
        </div>
      </div>
    );
  }
}
