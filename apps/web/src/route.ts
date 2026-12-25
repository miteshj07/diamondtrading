import { useEffect, useState } from 'react';

export const ROUTES = ['stock', 'purchase', 'parties', 'settings'] as const;
export type Route = (typeof ROUTES)[number];
export type Go = (route: Route) => void;

const fromHash = (): Route => {
  const name = window.location.hash.replace(/^#\/?/, '');
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : 'stock';
};

/** Hash routes (#/stock) work on any static host with no server rewrites. */
export function useRoute(): [Route, Go] {
  const [route, setRoute] = useState<Route>(fromHash);
  useEffect(() => {
    const onChange = () => setRoute(fromHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return [
    route,
    (next) => {
      window.location.hash = `#/${next}`;
    },
  ];
}
