export const search = (books: { title: string }[], query: string) => books.filter((book) => book.title.toLowerCase().includes(query.toLowerCase()))
