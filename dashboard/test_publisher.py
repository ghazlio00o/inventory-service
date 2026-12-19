import unittest,datetime
from publisher import envelope,backoff,publish
class Contract(unittest.TestCase):
    def test_envelope(self):
        t=datetime.datetime(2026,1,1,tzinfo=datetime.timezone.utc)
        row=['abc',1,2,'inventory.stock.reserved',1,t,{'orderId':'o'}]
        self.assertEqual(envelope(row)['correlationId'],'o')
        self.assertEqual(envelope(row)['occurredAt'],'2026-01-01T00:00:00Z')
        row[-1]={}
        self.assertNotIn('correlationId',envelope(row))
    def test_bound(self):
        self.assertEqual([backoff(i) for i in range(7)],[1,2,4,8,16,30,30])
    def test_isolation(self):
        for db in ['inventory_test','inventory_db','lab8_regression']:
            with self.assertRaises(ValueError): publish(db,True)
