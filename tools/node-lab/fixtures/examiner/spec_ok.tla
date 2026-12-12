---- MODULE spec_ok ----
EXTENDS Naturals
VARIABLE x

Init == x = 0
Next == x' = IF x < 2 THEN x + 1 ELSE 0
Spec == Init /\ [][Next]_x
TypeOK == x \in {0, 1, 2}
====
