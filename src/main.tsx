import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import Student from './Student';
import Booth from './Booth';
import './styles.css';

const isBooth = () => window.location.hash === '#/booth';

function App() {
  const [booth, setBooth] = useState(isBooth);
  const [page, setPage] = useState(0);
  useEffect(() => {
    const route = () => { setBooth(isBooth()); setPage((value) => value + 1); window.scrollTo(0, 0); };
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
  useEffect(() => { document.title = booth ? 'Justism | 운영자 촬영' : 'Justism | 사진 찾기'; }, [booth]);
  return booth ? <Booth key={`booth-${page}`} /> : <Student key={`student-${page}`} />;
}

createRoot(document.getElementById('root')!).render(<App />);
