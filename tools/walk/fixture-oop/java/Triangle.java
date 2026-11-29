class Triangle implements Shape, Comparable<Triangle> {
    private final double b;
    private final double h;

    Triangle(double b, double h) {
        this.b = b;
        this.h = h;
    }

    public double area() {
        return b * h / 2;
    }

    public int compareTo(Triangle o) {
        return Double.compare(area(), o.area());
    }
}
