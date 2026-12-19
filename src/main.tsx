import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import Student from './Student';
import Booth from './Booth';
import Admin from './Admin';
import './styles.css';

const currentRoute = () => window.location.hash === '#/booth' ? 'booth' : window.location.hash === '#/admin' ? 'admin' : 'student';

function App() {
  const [view, setView] = useState(currentRoute);
  const [page, setPage] = useState(0);
  useEffect(() => {
    const route = () => { setView(currentRoute()); setPage((value) => value + 1); window.scrollTo(0, 0); };
    const clear = () => flushSync(() => setPage((value) => value + 1));
    const resume = (event: PageTransitionEvent) => { if (event.persisted) route(); };
    window.addEventListener('hashchange', route);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('hashchange', route);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', resume);
    };
  }, []);
  useEffect(() => { document.title = view === 'booth' ? 'Justism | 운영자 촬영' : view === 'admin' ? 'Justism | 관리자' : 'Justism | 사진 찾기'; }, [view]);
  if (view === 'admin') return <Admin key={`admin-${page}`} />;
  return view === 'booth' ? <Booth key={`booth-${page}`} /> : <Student key={`student-${page}`} />;
}

createRoot(document.getElementById('root')!).render(<App />);
