import { Collection, Model, Q } from '@nozbe/watermelondb';

/**
 * Observes one record by id. Unlike findAndObserve(), which errors when the record
 * isn't stored, this emits null and then the record once it arrives.
 */
export const observeRecord = <T extends Model>(
  collection: Collection<T>,
  id: string,
  onChange: (record: T | null) => void,
): { unsubscribe: () => void } => {
  let recordSubscription: { unsubscribe: () => void } | null = null;
  const stopRecord = () => {
    recordSubscription?.unsubscribe();
    recordSubscription = null;
  };

  const querySubscription = collection
    .query(Q.where('id', id))
    .observe()
    .subscribe(([record]) => {
      stopRecord();
      if (record) recordSubscription = record.observe().subscribe(r => onChange(r as T));
      else onChange(null);
    });

  return {
    unsubscribe: () => {
      querySubscription.unsubscribe();
      stopRecord();
    },
  };
};
