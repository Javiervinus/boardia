import { Component, type ReactNode } from 'react';
import { forgetPicture } from '../store.ts';
import { s } from '../strings/index.ts';

/**
 * A board that cannot be drawn never leaves the window empty. The first time, the app forgets the picture it kept and
 * draws again while the server answers, as on a first start. If it fails again, it says so and offers to load again.
 */
export class Guard extends Component<{ children: ReactNode }, { tries: number; broken: boolean }> {
  override state = { tries: 0, broken: false };

  static getDerivedStateFromError(): { broken: boolean } {
    return { broken: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error('The board could not be drawn', error);
    if (this.state.tries > 0) return;
    forgetPicture();
    this.setState({ tries: 1, broken: false });
  }

  override render(): ReactNode {
    if (!this.state.broken) return <Retry key={this.state.tries}>{this.props.children}</Retry>;
    if (this.state.tries === 0) return null;
    return (
      <div id="window">
        <main id="main">
          <div id="views-host">
            <div id="blank" className="view on">
              <div className="first" role="alert">
                <h2>{s.app.broken}</h2>
                <p>{s.app.brokenHelp}</p>
                <div>
                  <button type="button" className="btn ink" onClick={() => location.reload()}>
                    {s.app.reload}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }
}

/** A new key draws the board from nothing again. */
const Retry = ({ children }: { children: ReactNode }) => <>{children}</>;
