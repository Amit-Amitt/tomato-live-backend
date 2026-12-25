import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Actor } from './api';

type Session = {
  actor: Actor | null;
  setActor: (actor: Actor | null) => void;
  actors: Actor[];
  addActors: (actors: Actor[]) => void;
  orderIds: string[];
  addOrder: (id: string) => void;
};
const Context = createContext<Session | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const [actor, setActor] = useState<Actor | null>(null);
  const [actors, setActors] = useState<Actor[]>([]);
  const [orderIds, setOrderIds] = useState<string[]>([]);
  const value = useMemo<Session>(
    () => ({
      actor,
      setActor,
      actors,
      addActors: (next) => setActors((current) => [...current, ...next]),
      orderIds,
      addOrder: (id) =>
        setOrderIds((current) => (current.includes(id) ? current : [id, ...current])),
    }),
    [actor, actors, orderIds],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSession() {
  const value = useContext(Context);
  if (!value) throw new Error('SessionProvider missing');
  return value;
}
