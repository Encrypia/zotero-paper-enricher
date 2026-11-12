import type {JournalListEditor} from '../adapters/manual-journal-list.js';
import {mountJournalList} from '../../ui/dom/journal-list.js';
import {currentWindow,currentDocument} from '../../ui/dom/dom-types.js';
const win=currentWindow(),doc=currentDocument();
win?.addEventListener('DOMContentLoaded',()=>{const args=win.arguments?.[0] as JournalListEditor|undefined;if(!args||!doc){win.close();return}const dispose=mountJournalList(doc,args);win.addEventListener('unload',dispose)});
