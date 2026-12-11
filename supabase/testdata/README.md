# Test members

`seed.sql` adds six throwaway members ("Maja (test)" … "Karim (test)", PIN 1234)
with top-3 rankings, ratings on the Read shelf, "I've read it" marks and two
suggestions of their own (Babel, The Remains of the Day, with page counts).
Every row they own uses an ID starting with `7e57da7a`.

`cleanup.sql` deletes all of it and nothing else. Both run as the service role
(Supabase SQL editor or connector) and are safe to run again.

If a test suggestion gets chosen as the next read, cleanup still removes it
(along with its archived rankings).
