/**
 * @internal One holder's claim on a resource shared by every holder of the same key: made on the
 * first claim, disposed when the last claim is released.
 */
export interface FXLease<R> {
  readonly resource: R;
  /** Whether no other claim holds the resource, so that releasing this one disposes it. */
  readonly last: boolean;
  /** Gives the claim up; a second call is a no-op. */
  release(): void;
}

interface FXLeaseEntry<R> {
  readonly resource: R;
  users: number;
}

/** @internal Resources shared by key and counted by their claims. */
export class FXSharedLeases<K, R> {
  private readonly entries = new Map<K, FXLeaseEntry<R>>();

  /** `dispose` frees a resource no claim holds any longer. */
  constructor(private readonly dispose: (resource: R) => void) {}

  /** A claim on the resource of `key`, made by `create` when there is none yet. */
  public acquire(key: K, create: () => R): FXLease<R> {
    const { entries } = this;
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = { resource: create(), users: 0 };
      entries.set(key, entry);
    }
    const claimed = entry;
    claimed.users += 1;
    let released = false;
    const disposeResource = this.dispose;
    return {
      resource: claimed.resource,
      get last(): boolean {
        return !released && claimed.users === 1 && entries.get(key) === claimed;
      },
      release: (): void => {
        if (released) {
          return;
        }
        released = true;
        claimed.users -= 1;
        /* An entry forgotten since is no longer in the map, and its resource is already gone. */
        if (claimed.users === 0 && entries.get(key) === claimed) {
          entries.delete(key);
          disposeResource(claimed.resource);
        }
      },
    };
  }

  /** Forgets every resource without disposing it: for resources that went with their owner. A
   *  claim still held then releases nothing, and the next claim of its key makes the resource
   *  anew. */
  public forget(): void {
    this.entries.clear();
  }
}
