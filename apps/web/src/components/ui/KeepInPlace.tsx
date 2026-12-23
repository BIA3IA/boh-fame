import { Component, createRef, type ReactNode } from "react";

/**
 * What is inside stays under the finger while `active`, from the tap that starts it, even if
 * something appears or goes away around it. Browsers may do it on their own (scroll anchoring), but not all of them and not always: what
 * they have already corrected is not corrected twice.
 */
export class KeepInPlace extends Component<{ active: boolean; children: ReactNode }> {
  box = createRef<HTMLDivElement>();
  frame = 0;

  // Only a class can look at the page just before it changes.
  override getSnapshotBeforeUpdate(before: { active: boolean }): number | null {
    return before.active || this.props.active ? (this.box.current?.getBoundingClientRect().top ?? null) : null;
  }

  override componentDidUpdate(_props: unknown, _state: unknown, top: number | null) {
    if (top === null) return;
    const correct = () => {
      const moved = (this.box.current?.getBoundingClientRect().top ?? top) - top;
      if (Math.abs(moved) >= 1) window.scrollBy?.({ top: moved, behavior: "instant" });
    };
    correct();
    // The browser's own correction comes with the next frame, even when nothing had moved until then.
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(correct);
    });
  }

  override componentWillUnmount() {
    cancelAnimationFrame(this.frame);
  }

  override render() {
    return <div ref={this.box}>{this.props.children}</div>;
  }
}
