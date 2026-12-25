import { useEffect, useState } from 'react';

export const ROUTES = ['home', 'stock', 'memo', 'deals', 'purchase', 'sale', 'payments', 'books', 'parties', 'settings'] as const;
export type RouteName = (typeof ROUTES)[number];
export interface Route {
  name: RouteName;
  /** What to open on that screen: "#/stock/RI%203101". */
  arg: string;
}
export type Go = (name: RouteName, arg?: string) => void;

const fromHash = (): Route => {
  const [name = '', ...rest] = window.location.hash.replace(/^#\/?/, '').split('/');
  let arg = '';
  try {
    arg = decodeURIComponent(rest.join('/'));
  } catch {
    // a mistyped address opens the screen without a selection
  }
  return (ROUTES as readonly string[]).includes(name) ? { name: name as RouteName, arg } : { name: 'home', arg: '' };
};

export const href = (name: RouteName, arg = ''): string => `#/${name}${arg ? `/${encodeURIComponent(arg)}` : ''}`;

/** Hash routes work on any static host with no server rewrites. */
export function useRoute(): [Route, Go] {
  const [route, setRoute] = useState<Route>(fromHash);
  useEffect(() => {
    const onChange = () => {
      setRoute(fromHash());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return [
    route,
    (name, arg) => {
      window.location.hash = href(name, arg);
    },
  ];
}
