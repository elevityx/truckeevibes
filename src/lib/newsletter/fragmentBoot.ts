/** Inline boot for /newsletter/*: stash #c= / #t= credentials before the app loads (AC-N1-42). */
export const FRAGMENT_BOOT =
  "(function(){var h=location.hash;if(!h||h.charAt(0)!=='#')return;var p=h.slice(1);if(p.indexOf('c=')===0||p.indexOf('t=')===0){try{sessionStorage.setItem('nl:cred',p);}catch(e){}history.replaceState(null,'',location.pathname);}})();";