// Whether this is the browser's first load of the site, which downloads RIDE, the Linux VM and the
// snapshot of Dyalog before the session is ready. Local storage holds a record that the site has
// started (recordStart, once the session is ready); later loads find the downloads in the browser's
// HTTP cache unless a deployment has replaced them. Without storage this cannot be told, and the
// load is not taken for a first one.
const STARTED = "ride-dyalog:started";

export function firstLoad(storage) {
  try {
    return storage ? storage.getItem(STARTED) === null : false;
  } catch {
    return false;
  }
}

export function recordStart(storage) {
  try {
    storage?.setItem(STARTED, "1");
  } catch {
    // Storage that refuses writes leaves every load a first one, which only shows the message again.
  }
}
