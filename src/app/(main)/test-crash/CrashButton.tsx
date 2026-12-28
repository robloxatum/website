"use client";

import { useState } from "react";

/** Used by the test-only page beside it. */
export function CrashButton() {
  const [message, setMessage] = useState("");
  const [crash, setCrash] = useState(false);
  if (crash) throw new TypeError(message);
  return (
    <div className="p-10">
      <label>
        Message <input value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <button type="button" onClick={() => setCrash(true)}>
        Crash
      </button>
    </div>
  );
}
