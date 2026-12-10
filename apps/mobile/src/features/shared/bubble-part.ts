import { createContext, type ReactNode, useContext } from "react";
import type { ViewStyle } from "react-native";
import { corners, RADIUS } from "@/ui/radius";

/**
 * A card under someone else's words in a conversation of bubbles: it is a bubble of the same message, so it takes the
 * bubble's fill (and its light edge over a background) instead of the raised surface and its shadow (`useSurface`),
 * the one gap under the part above it as every part of the message. Null elsewhere (a conversation of lines, my own row, Atividade, Início).
 */
export interface BubblePart {
  fill: string;
  /** The bubble's face over its fill (`bubbleFace`), so the card lies in the same light as the words above it. */
  face?: string;
  edge: ViewStyle | null;
}
export const BubblePartContext = createContext<BubblePart | null>(null);
export const useBubblePart = () => useContext(BubblePartContext);

/**
 * A conversation's one shape, for every bubble and every card in a message (its tools, what it changed, a request, a
 * file, its work, a proposal): the bubbles' 18 on three corners and the top left cut (6), on the side the words come
 * from (my bubbles mirror it, top right).
 */
export const MESSAGE_CARD_CORNERS = corners(RADIUS.sm, RADIUS.xl, RADIUS.xl, RADIUS.xl);

/** A card in a bubble group: the conversation's one shape, as the bubbles above it. */
export const BUBBLE_PART_CORNERS = MESSAGE_CARD_CORNERS;

/**
 * A bubble or a card of a turn right over another of the same turn (a card under it, the turn's next message): its
 * bottom corner on the words' side squares off too, to meet the cut top corner under it (`useSeam`).
 */
export const BUBBLE_PART_JOINED = corners(RADIUS.sm, RADIUS.xl, RADIUS.xl, RADIUS.sm);

/** Someone else's bubble: the conversation's one shape. */
export const THEIR_BUBBLE_CORNERS = MESSAGE_CARD_CORNERS;

/** Someone else's bubble right over another piece of its turn: joined as a card is. */
export const THEIR_BUBBLE_JOINED = BUBBLE_PART_JOINED;

/** My bubble, on the right: the same shape mirrored, its top right cut. */
export const MY_BUBBLE_CORNERS = corners(RADIUS.xl, RADIUS.sm, RADIUS.xl, RADIUS.xl);

/** My bubble right over my next one in a run: its bottom right squares off to meet that one's cut top. */
export const MY_BUBBLE_JOINED = corners(RADIUS.xl, RADIUS.sm, RADIUS.sm, RADIUS.xl);

/**
 * A message in bubbles with no words whose one card is a request (an approval, a question, a secret, an offer such as
 * Connect, an agent that can't answer now or paused): the card is the message's bubble and its name (`who`, null in a
 * grouped row) leads the card's first line. Null elsewhere: the other looks keep the card as it is.
 */
export interface BubbleHead {
  /** The message's name line. */
  who: ReactNode;
}
export const BubbleHeadContext = createContext<BubbleHead | null>(null);
export const useBubbleHead = () => useContext(BubbleHeadContext);

/**
 * Inside a message's own bubble, in its words' place (a wait for a computer or a device drawn as the words): a pill
 * there starts from the bubble's start as the web's does (`EventPill` `start`), never centred, and is no bubble itself.
 */
export const InBubbleContext = createContext(false);
