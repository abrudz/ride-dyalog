// The page's notice about the working folder (#rdnote). say(text) shows a lasting message, such
// as a warning that files are not kept; say(text, seconds) shows one for that long, after which
// the last lasting message returns, or the notice hides if there was none.
export function filesNote(element) {
  let lasting = "";
  let timer;
  return (text, seconds) => {
    clearTimeout(timer);
    if (!seconds) lasting = text;
    element.textContent = text;
    element.hidden = false;
    if (seconds) {
      timer = setTimeout(() => {
        element.textContent = lasting;
        element.hidden = !lasting;
      }, seconds * 1000);
    }
  };
}
