// A render error outside a panel's own boundary would unmount the whole tree and leave the browser tab blank. This says what broke,
// lets the person copy it, and offers the one way back: loading the page again. Saved work is on the server and is not touched.
import { Component, type ContextType, type ErrorInfo, type ReactNode } from 'react';
import { LocaleContext } from '../../vendor/webstudio/src/lib/i18n/localeContext';
import { failureText } from '../../vendor/webstudio/src/lib/failureText';
import { CopyButton } from '../../vendor/webstudio/src/ui/CopyButton';

type State = { readonly failure: undefined } | { readonly failure: { readonly detail: unknown } };

export class StudioBoundary extends Component<{ readonly children: ReactNode }, State> {
  static override contextType = LocaleContext;
  declare context: ContextType<typeof LocaleContext>;
  override state: State = { failure: undefined };

  static getDerivedStateFromError(error: unknown): State {
    return { failure: { detail: error } };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[studio] render error reached the top of the interface', error, info.componentStack);
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === undefined) {
      return this.props.children;
    }
    const detail = failureText(failure.detail, this.context.translate);
    return (
      <div className="studio-boundary" role="alert">
        <h1>{this.context.translate('ui.appBoundary.title')}</h1>
        <p>{detail}</p>
        <div className="studio-boundary-actions">
          <CopyButton className="studio-boundary-button" text={detail} />
          <button type="button" className="studio-boundary-button" onClick={() => window.location.reload()}>
            {this.context.translate('ui.appBoundary.reload')}
          </button>
        </div>
      </div>
    );
  }
}
