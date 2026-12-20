import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import './styles.css';

if (location.hash === '#canvas-capture' && !window.workspace) {
  window.renderCanvasCapture = async input => (await import('./workspace/canvas-capture')).renderCanvasCapture(input);
  window.renderCanvasInspection = async input => (await import('./workspace/canvas-capture')).renderCanvasInspection(input);
} else {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
