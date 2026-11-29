import java.util.ArrayList;
import java.util.List;

class Repo<T> {
    protected final List<T> items = new ArrayList<>();

    void add(T item) {
        items.add(item);
    }
}

class TriangleRepo extends Repo<Triangle> {
    double total() {
        return items.stream().mapToDouble(Triangle::area).sum();
    }
}
