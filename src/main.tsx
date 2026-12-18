import './map/maplibreSetup';
import { render } from 'preact';
import { App } from './ui/App';
import { initStore } from './state/store';
import './styles.css';

void initStore();
render(<App />, document.getElementById('app')!);
