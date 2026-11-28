import './styles.css';
import { App } from './app/app';

const app = new App();
// `?debug` exposes the app for end-to-end tests and console poking
if (new URLSearchParams(location.search).has('debug')) (window as unknown as { __app: App }).__app = app;
