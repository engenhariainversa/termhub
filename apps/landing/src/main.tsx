import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { detectLang } from './i18n';
import { parseStoryParams } from './story/path';
import './index.css';

const container = document.getElementById('root')!;
const app = (
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// index.html carries the default story in pt (src/prerender.tsx). A reader who gets exactly that page
// hydrates it, so the text already on screen stays; anyone else (another language, a path in the URL)
// gets a fresh render, since hydrating different markup would only throw it away with an error.
const story = parseStoryParams(window.location.search);
const matchesPrerender = detectLang() === 'pt' && !story.path && !story.agent && !story.team;
if (container.firstElementChild && matchesPrerender) {
  ReactDOM.hydrateRoot(container, app);
} else {
  container.textContent = '';
  ReactDOM.createRoot(container).render(app);
}
