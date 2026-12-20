# Service discovery in practice

These fictional examples illustrate the reasoning, not required output formats.

## Explore an unfamiliar service

```text
/skill:service-discovery Help me understand the library holds service. I have no change in mind.
```

The library handbook says a hold gives a reader a place in line. The mobile app labels a book “reserved” as soon as the reader joins. An E2E scenario starts with an available copy and ends with a pickup notice. Is a hold a promise that a specific copy is waiting?

**Show the working model early.** “I think a hold joins a queue for a title, and returning a copy makes it ready for the first reader. Is that how staff use ‘ready’?” The librarian clarifies that a return can allocate a copy, but staff must scan it at the pickup desk before it is ready.

**Look for the case the test missed.** A transfer between branches separates allocation from pickup. A recorded transfer shows a copy assigned to a reader while the app still reports ‘in transit’. The pickup scan changes the status to ‘ready’; a worker later requests a notification. The app can read the new status before that request. If an isolated mutation test is authorized, move readiness to the return step. Would the existing E2E assertion notice the premature promise, or only check the eventual notice?

**A sufficient answer:** The holds service manages a reader's place in line for a title. Allocation links a particular copy to that reader; readiness depends on the pickup scan, not just the return (staff clarification and transfer trace). A reader may therefore have an assigned copy they cannot collect yet. The trace shows a notification request, not delivery. It does not establish how long the library keeps an uncollected copy.

## Assess a proposed change

```text
/skill:service-discovery Can ticket checkout look up the latest price instead of storing a quote at reservation time? Use only the supplied code and traces.
```

**Evidence.** The reservation code stores a quoted amount and returns a hold ID. Checkout reads that amount for an unexpired hold. An assertion in the supplied test code expects a payment request for 40 after a quote of 40. The price never changes, so either implementation could pass. No run result, deployed version or owner policy is supplied.

**Find the binding moment.** Vary the price between getting the reference and using it. In the supplied trace, hold H1 stores 40. The organizer changes the price to 55. A new hold H2 stores 55. While both holds are valid, checkout submits 40 for H1 and 55 for H2. H2 shows that the new price was already available to new reservations. The trace ends before the payment provider responds.

**A short decision card:** This is not a behavior-preserving refactor for existing, unexpired holds. A fresh lookup would submit 55 for H1 instead of the recorded 40. The evidence establishes the requested amount, not the amount ultimately charged. If repricing is intentional, ask the product owner whether outstanding holds keep their quote and until which event. That policy question does not prevent us from identifying the behavior change.

## When a convincing result is too weak

- **Same success status, wrong target.** Compare the intended consumer and operation with the actual request. Would the assertion fail if a different item won, a duplicate appeared or a preview wrote state? Ignore ordering only where the contract permits it.
- **A boundary hidden by the fixture.** Compare just before, exactly at and just after expiry. A new user losing eligibility need not mean an existing user loses access. Check what survives a later read or rollback.
- **Correct before and after, wrong during.** A partial write and a reader spanning two complete versions can both yield a mixed result. Pause the writer or the reader separately in an authorized isolated check. A forced ordering proves possibility, not frequency.
- **A retry appears harmless.** If the first write succeeded but its acknowledgement was lost, count downstream effects after retry, not just successful responses.
- **One phase gets faster.** Match process roles, dependency latency, data size and traffic mix. Compare steady reads with reads during updates. A shorter request can coexist with a longer wait for the consumer-visible effect.
