"use client";

import { createContext, useContext } from "react";
import type { Person } from "@/lib/prism/pulls/mentions";

// Who can be @mentioned on this pull request, handed down once to every comment box under it (the Conversation list, a reply, an edit, a diff-line box).
// It only feeds the picker; who is actually notified is decided on the server from the saved text.
const Ctx = createContext<readonly Person[]>([]);
export const MentionProvider = ({ people, children }: { people: readonly Person[]; children: React.ReactNode }) => <Ctx.Provider value={people}>{children}</Ctx.Provider>;
export const useMentionPeople = () => useContext(Ctx);
