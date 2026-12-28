import { browserEnv, createApp } from './app.js';

createApp(document.getElementById('app'), browserEnv());
