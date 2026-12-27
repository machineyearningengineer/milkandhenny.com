import { searchPeople, searchPurchaserContacts } from "./directory.server";

const ADMIN_PEOPLE_LIMIT = 100;

export async function searchAdminPeople(search: string) {
  const [people, purchaserContacts] = await Promise.all([
    searchPeople(search, ADMIN_PEOPLE_LIMIT),
    searchPurchaserContacts(search, ADMIN_PEOPLE_LIMIT),
  ]);
  return {
    people,
    purchaserContacts,
    /** There may be more than the list shows, so it asks for a name. */
    more: people.length >= ADMIN_PEOPLE_LIMIT || purchaserContacts.length >= ADMIN_PEOPLE_LIMIT,
  };
}
