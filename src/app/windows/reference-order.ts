import type {ReferenceOrderEditor} from '../adapters/manual-reference-order.js';
import {mountReferenceList} from '../../ui/dom/reference-list.js';
import {currentWindow,currentDocument} from '../../ui/dom/dom-types.js';
const win=currentWindow(),doc=currentDocument();
win?.addEventListener('DOMContentLoaded',()=>{const args=win.arguments?.[0] as ReferenceOrderEditor|undefined;if(!args||!doc){win.close();return}const dispose=mountReferenceList(doc,win,args);win.addEventListener('unload',dispose)});
