import { describe, expect, it } from 'vitest';
import { activeUnit, canUndoMove, createBattle, moveUnit, startNextTurn, undoMove } from '../src/core/battle';
import { reachableTiles } from '../src/core/pathfinding';
import { millFordSetup } from '../src/data';
import { samePoint } from '../src/core/grid';

function playerTurn() {
  const s = createBattle(millFordSetup(), 3);
  for (let i = 0; i < 50; i++) {
    const u = startNextTurn(s)!;
    if (u.team === 'player' && !u.civilian) return { s, u };
    s.moved = true; s.acted = true; // skip foes without acting
    s.activeId = null;
  }
  throw new Error('no player turn');
}

describe('move undo (Producer Dec 18 #6)', () => {
  it('puts the unit back, facing and all, and lets it move again', () => {
    const { s, u } = playerTurn();
    const events = s.events.length;
    // Face away from the destination so the move is sure to turn the unit (QA on #91).
    const dest = reachableTiles(s, u).map((n) => n.pos).find((p) => !samePoint(p, u.pos))!;
    u.facing = dest.x > u.pos.x ? 'W' : dest.x < u.pos.x ? 'E' : dest.y > u.pos.y ? 'N' : 'S';
    const from = { ...u.pos }, facing = u.facing;
    moveUnit(s, u.id, dest);
    expect(canUndoMove(s)).toBe(true);
    expect(u.facing).not.toBe(facing);
    undoMove(s);
    expect(activeUnit(s)!.pos).toEqual(from);
    expect(u.facing).toBe(facing);
    expect(s.moved).toBe(false);
    expect(s.events.length).toBe(events);
    expect(canUndoMove(s)).toBe(false);
    moveUnit(s, u.id, dest);
    expect(s.moved).toBe(true);
  });
  it('is gone once the unit acts', () => {
    const { s, u } = playerTurn();
    const dest = reachableTiles(s, u).map((n) => n.pos).find((p) => !samePoint(p, u.pos))!;
    moveUnit(s, u.id, dest);
    s.acted = true;
    expect(canUndoMove(s)).toBe(false);
    expect(() => undoMove(s)).toThrow();
  });
});
