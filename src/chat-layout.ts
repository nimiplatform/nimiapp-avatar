// A resize changes the number of wrapped lines. Refit at the bottom only
// while the reader is still on the same last message.
export function openHistory(pane: HTMLElement) {
  let tail = pane.lastElementChild;
  const remember = () => {
    const bottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 1;
    tail = bottom ? pane.lastElementChild : null;
  };
  const fit = () => {
    if (!tail || tail !== pane.lastElementChild) return;
    pane.style.height = '';
    const limit = pane.getBoundingClientRect().height;
    const style = getComputedStyle(pane);
    const padding =
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth);
    const bottom = tail.getBoundingClientRect().bottom;
    let height = 0;
    for (let line: Element | null = tail; line; line = line.previousElementSibling) {
      const needed = bottom - line.getBoundingClientRect().top + padding;
      if (needed > limit) break;
      height = needed;
    }
    if (height >= limit * 0.45) pane.style.height = Math.ceil(height) + 'px';
    pane.scrollTop = pane.scrollHeight;
  };
  fit();
  pane.addEventListener('scroll', remember);
  window.addEventListener('resize', fit);
  return () => {
    pane.removeEventListener('scroll', remember);
    window.removeEventListener('resize', fit);
  };
}
