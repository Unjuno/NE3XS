// Isolated runtime only: shared instance required across writers and sockets.
export function createHub() {
  const subscribers = new Map();
  return {
    watch(user, fn) {
      if (!subscribers.has(user)) subscribers.set(user,new Set());
      const set=subscribers.get(user);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (!set.size && subscribers.get(user)===set) subscribers.delete(user);
      };
    },
    notify(user,reply) {
      for (const fn of subscribers.get(user) || []) {
        try { fn(reply); } catch { /* notification failure cannot undo a commit */ }
      }
    }
  };
}
