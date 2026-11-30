// Decides from the interpreter's messages when RIDE's session is usable. RIDE asks for the session
// log right after Identify and appends the reply to the session; input typed before that reply is
// displaced. Ready means both the log has arrived and the interpreter has shown an idle prompt.
export function readinessTracker(onReady) {
  let log = false;
  let idle = false;
  let done = false;
  return (data) => {
    if (done || typeof data !== "string") return;
    if (data.startsWith('["ReplyGetLog"')) log = true;
    else if (data.startsWith('["SetPromptType"')) idle = JSON.parse(data)[1].type === 1;
    if (log && idle) {
      done = true;
      onReady();
    }
  };
}
