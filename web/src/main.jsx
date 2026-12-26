import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(<App />);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // Cache the assets already loaded, so the first visit is enough to open offline.
  navigator.serviceWorker.register('/sw.js');
  navigator.serviceWorker.ready.then(() => {
    const assets = [...document.querySelectorAll('script[src], link[rel=stylesheet]')].map((el) => el.src || el.href);
    caches.open('krikbuzz-v1').then((c) => c.addAll(['/', ...assets])).catch(() => {});
  });
}
