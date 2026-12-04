// Runs in the dashboard page. The extension renders all content. This script shows
// it and reports clicks. It loads nothing and knows nothing about the project.
(() => {
  "use strict";
  const vscode = acquireVsCodeApi();
  const busy = document.getElementById("busy");
  const tip = document.getElementById("tip");
  const saved = vscode.getState() ?? {};
  const open = new Set(saved.open ?? []);
  let restoreScroll = saved.scroll;

  const save = () => vscode.setState({ open: [...open], scroll: window.scrollY });
  const keyOf = (element) =>
    element?.id || (element?.dataset?.action ? `${element.dataset.action} ${element.dataset.argument ?? ""}` : "");

  function update(sections) {
    const focused = keyOf(document.activeElement);
    for (const [id, content] of Object.entries(sections)) {
      const section = document.getElementById(id);
      if (!section) {
        continue;
      }
      // A version that is being typed must survive an update.
      const input = section.querySelector("input:focus");
      const typed = input && { value: input.value, id: input.id };
      section.innerHTML = content;
      section.hidden = content.trim() === "";
      for (const element of section.querySelectorAll("[data-grow]")) {
        element.style.flexGrow = element.dataset.grow;
      }
      for (const details of section.querySelectorAll("details[data-key]")) {
        details.open = open.has(details.dataset.key);
      }
      if (typed) {
        const next = document.getElementById(typed.id);
        next.value = typed.value;
        next.focus();
      }
    }
    if (focused && document.activeElement === document.body) {
      [...document.querySelectorAll("button, input")].find((element) => keyOf(element) === focused)?.focus();
    }
    if (restoreScroll !== undefined) {
      window.scrollTo(0, restoreScroll);
      restoreScroll = undefined;
    }
  }

  function send(action, argument) {
    if (!["setFilter", "openFile", "clearScan"].includes(action)) {
      busy.textContent = "Working…";
      document.body.classList.add("working");
    }
    vscode.postMessage({ action, argument });
  }

  window.addEventListener("message", ({ data }) => {
    if (data.type === "update") {
      update(data.sections);
      if (data.reveal) {
        document.getElementById(data.reveal)?.scrollIntoView({ block: "start" });
      }
    } else if (data.type === "idle") {
      busy.textContent = "";
      document.body.classList.remove("working");
    }
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (button) {
      send(button.dataset.action, JSON.parse(button.dataset.argument));
    }
  });

  document.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = new FormData(event.target).get("value").trim();
    if (value) {
      send(event.target.dataset.action, value);
    }
  });

  // "toggle" does not bubble.
  document.addEventListener(
    "toggle",
    ({ target }) => {
      if (target.dataset?.key && target.isConnected) {
        open[target.open ? "add" : "delete"](target.dataset.key);
        save();
      }
    },
    true,
  );
  window.addEventListener("scroll", save, { passive: true });

  function showTip(row, x, y) {
    const [title, ...lines] = JSON.parse(row.dataset.tip);
    const heading = document.createElement("strong");
    heading.textContent = title;
    tip.replaceChildren(
      heading,
      ...lines.map((line) => {
        const element = document.createElement("div");
        element.textContent = line;
        return element;
      }),
    );
    tip.hidden = false;
    tip.style.left = `${Math.max(8, Math.min(x + 12, window.innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(y + 12, window.innerHeight - tip.offsetHeight - 8))}px`;
  }
  document.addEventListener("pointermove", (event) => {
    const row = event.target.closest?.("[data-tip]");
    if (row) {
      showTip(row, event.clientX, event.clientY);
    } else {
      tip.hidden = true;
    }
  });
  document.addEventListener("focusin", ({ target }) => {
    const row = target.closest("[data-tip]");
    if (row?.matches(":focus-visible")) {
      const { left, bottom } = row.getBoundingClientRect();
      showTip(row, left, bottom);
    }
  });
  document.addEventListener("focusout", () => {
    tip.hidden = true;
  });

  vscode.postMessage({ action: "ready" });
})();
