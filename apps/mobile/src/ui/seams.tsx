import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * The pieces of one turn that join where they touch (in a conversation of bubbles: its bubble, the cards under it and
 * the lines between them), as the web's bubbles do. Each piece that draws a shape or a line takes its place
 * (`useSeam`) while it is drawn; a shape learns whether the next piece under it is a shape too, whose cut top corner
 * its own bottom corner squares off to meet, or a line, under which it stays round. After the turn's last piece comes
 * the turn's next message (`goesOn`).
 */
export type SeamKind = "shape" | "line";

/** The piece that stands next under the place `at`; in one place a shape wins over a line (a card holding one). */
export function pieceUnder(pieces: Iterable<{ at: number; kind: SeamKind }>, at: number): SeamKind | null {
  let next = Number.POSITIVE_INFINITY;
  let kind: SeamKind | null = null;
  for (const piece of pieces) {
    if (piece.at <= at || piece.at > next) continue;
    if (piece.at < next || piece.kind === "shape") kind = piece.kind;
    next = piece.at;
  }
  return kind;
}

/** A shape's bottom meets another shape: the next piece under it is one, or there is none and the turn goes on. */
export const seamJoins = (under: SeamKind | null, goesOn: boolean) => under === "shape" || (under === null && goesOn);

class Seams {
  private readonly pieces = new Map<symbol, { at: number; kind: SeamKind }>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  put(id: symbol, at: number, kind: SeamKind) {
    const had = this.pieces.get(id);
    if (had?.at === at && had.kind === kind) return;
    this.pieces.set(id, { at, kind });
    this.tell();
  }

  drop(id: symbol) {
    if (this.pieces.delete(id)) this.tell();
  }

  under(at: number): SeamKind | null {
    return pieceUnder(this.pieces.values(), at);
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }
}

const SeamsContext = createContext<{ seams: Seams; goesOn: boolean } | null>(null);
const SeamPlace = createContext<number | null>(null);
const noSubscribe = () => () => {};

/**
 * One turn's pieces, each in its place: a child's place is its position among the children, nulls counted, so a piece
 * keeps it while the ones around it come and go; a fragment's children (a message's cards, its foot) take places
 * between their fragment's and the next.
 */
export function TurnPieces({ goesOn, children }: { goesOn: boolean; children: ReactNode }) {
  const [seams] = useState(() => new Seams());
  const value = useMemo(() => ({ seams, goesOn }), [seams, goesOn]);
  return <SeamsContext.Provider value={value}>{placed(children, 0, 1)}</SeamsContext.Provider>;
}

function placed(children: ReactNode, base: number, step: number): ReactNode {
  return Children.map(children, (child, i) => {
    const at = base + i * step;
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      return placed(child.props.children, at, step / 100);
    }
    return child === null || child === undefined || typeof child === "boolean" ? null : (
      <SeamPlace.Provider value={at}>{child}</SeamPlace.Provider>
    );
  });
}

/**
 * A piece of a turn: a shape (a bubble, a card) or a line between them, in its place while `drawn`. A shape answers
 * whether its bottom meets another shape: the next piece under it is one, or it is the turn's last piece and the turn
 * goes on in the next message. Outside a turn (another look, my own row, a screen of its own), false.
 */
export function useSeam(kind: SeamKind, drawn = true): boolean {
  const turn = useContext(SeamsContext);
  const at = useContext(SeamPlace);
  const [id] = useState(() => Symbol("seam"));
  const seams = turn && at !== null && drawn ? turn.seams : null;
  useLayoutEffect(() => {
    if (!seams || at === null) return;
    seams.put(id, at, kind);
    return () => seams.drop(id);
  }, [seams, at, kind, id]);
  const under = useSyncExternalStore(seams?.subscribe ?? noSubscribe, () =>
    seams && at !== null && kind === "shape" ? seams.under(at) : "line",
  );
  return seamJoins(under, turn?.goesOn === true);
}
