import './map/maplibreSetup';
import { render } from 'preact';
import { App } from './ui/App';
import { initStore } from './state/store';
import { initStreets } from './map/actions';
import './styles.css';

void initStore();
void initStreets();
render(<App />, document.getElementById('app')!);
