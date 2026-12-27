/** Code-split components that render at once when their chunk is already there (React.lazy alone flashes its fallback, and React then holds it ~300 ms). */
import { Component, lazy, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { holdIntent } from './intent';

export function preloadable<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let ready: T | undefined, loading: Promise<{ default: T }> | undefined;
  const get = () => (loading ||= load().then((m) => { ready = m.default; return m; }, (e) => { loading = undefined; throw e; }));
  const Lazy = lazy(() => { const keep = holdIntent(); return get().then((m) => { keep(); return m; }); });
  const View = (props: ComponentProps<T>) => {
    const [C] = useState<ComponentType<any>>(() => ready || Lazy); // fixed for this mount: switching later would remount it
    return <C {...props} />;
  };
  return Object.assign(View, { prefetch: (): Promise<unknown> => get().catch(() => {}) });
}

/** A chunk that cannot be fetched (offline, or replaced by a newer version) shows a way back instead of a blank app. */
export class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="banner" role="alert"><div className="grow">This part of FinPlan could not load. Check your connection, then reload.</div><button className="btn sm" onClick={() => location.reload()}>Reload</button></div>;
  }
}
