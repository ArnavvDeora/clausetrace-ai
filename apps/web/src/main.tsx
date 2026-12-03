import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { SearchApp } from './SearchApp.js';
import { logStudyEvent } from './study.js';
import { captureToken } from './auth.js';
import { initSession } from './session.js';
import './index.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';

// Before anything fetches: the bot's link carries the token in the fragment.
captureToken();
// Before the first render: the page shows sign-in, the app, or a moment of waiting.
void initSession(API_URL);

// ?mode=search is the study's control condition (§7.6): the same corpus behind a
// search box. It is a query parameter rather than a route because the study hands
// participants a link, and a router would be the only thing in this app that needed
// one.
const control = new URLSearchParams(window.location.search).get('mode') === 'search';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {control ? (
      <SearchApp
        apiUrl={API_URL}
        onSearch={(query) => logStudyEvent(API_URL, 'search_issued', query)}
        onOpen={(match) => logStudyEvent(API_URL, 'match_opened', match.sourceUrl)}
      />
    ) : (
      <App />
    )}
  </StrictMode>,
);
