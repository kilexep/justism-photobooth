import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import Student from './Student';
import Booth from './Booth';
import Admin from './Admin';
import { currentRoute } from './routes';
import './styles.css';

function App() {
  const [view, setView] = useState(currentRoute);
  const [page, setPage] = useState(0);
  useEffect(() => {
    let activeView = currentRoute();
    const showRoute = (force = false) => {
      const next = currentRoute();
      if (!force && next === activeView) return;
      activeView = next;
      setView(next); setPage((value) => value + 1); window.scrollTo(0, 0);
    };
    const route = () => showRoute();
    const clear = () => flushSync(() => setPage((value) => value + 1));
    const resume = (event: PageTransitionEvent) => { if (event.persisted) showRoute(true); };
    window.addEventListener('popstate', route);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('popstate', route);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', resume);
    };
  }, []);
  useEffect(() => { document.title = view === 'booth' ? 'Justism | 사진 촬영' : view === 'admin' ? 'Justism | 관리자' : 'Justism | 사진 조회'; }, [view]);
  if (view === 'admin') return <Admin key={`admin-${page}`} />;
  return view === 'booth' ? <Booth key={`booth-${page}`} /> : <Student key={`student-${page}`} />;
}

createRoot(document.getElementById('root')!).render(<App />);
