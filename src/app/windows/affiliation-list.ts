import type {AffiliationListEditor} from '../adapters/manual-affiliation-list.js';
import {mountAffiliationList} from '../../ui/dom/affiliation-list.js';
import {currentWindow,currentDocument} from '../../ui/dom/dom-types.js';
const win=currentWindow(),doc=currentDocument();
win?.addEventListener('DOMContentLoaded',()=>{const args=win.arguments?.[0] as AffiliationListEditor|undefined;if(!args||!doc){win.close();return}const dispose=mountAffiliationList(doc,args);win.addEventListener('unload',dispose)});
