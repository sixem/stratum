export const getEmptyMessage = (query: string, unsupportedNameCount = 0) => {
  if (query.trim()) {
    return { title: "No matches", subtitle: `No results for "${query}".` };
  }
  if (unsupportedNameCount > 0) {
    return { title: "No displayable items", subtitle: "This folder contains filenames Stratum cannot represent." };
  }
  return { title: "This folder is empty", subtitle: "Drop files here to add them." };
};
